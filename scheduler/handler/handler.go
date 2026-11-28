package handler

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"crypto/rand"

	"github.com/robfig/cron/v3"
	"scheduler/config"
	"scheduler/cronmgr"
	"scheduler/model"
	"scheduler/store"
)

type Handler struct {
	cfg *config.Config
	st  *store.Store
	mgr *cronmgr.Manager
}

func New(cfg *config.Config, st *store.Store, mgr *cronmgr.Manager) *Handler {
	return &Handler{cfg: cfg, st: st, mgr: mgr}
}

// ── Auth ──────────────────────────────────────────────────────────────────────

type ctxKey string

const uuidKey ctxKey = "userUuid"

func (h *Handler) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		authHeader := r.Header.Get("Authorization")
		if authHeader == "" || !strings.HasPrefix(authHeader, "Bearer ") {
			writeError(w, http.StatusUnauthorized, "missing Authorization header")
			return
		}
		email, err := h.validateToken(authHeader)
		if err != nil || email == "" {
			writeError(w, http.StatusUnauthorized, "invalid or expired token")
			return
		}
		uid, err := h.st.GetUuidByEmail(email)
		if err != nil || uid == "" {
			writeError(w, http.StatusUnauthorized, "user not recognized")
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), uuidKey, uid)))
	}
}

func (h *Handler) validateToken(authHeader string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, h.cfg.ValidateURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", authHeader)
	req.Header.Set("X-Auth-Key", h.cfg.AuthServiceKey)

	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return "", fmt.Errorf("validate request: %w", err)
	}
	defer resp.Body.Close()

	var result struct {
		Valid bool   `json:"valid"`
		Email string `json:"email"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", err
	}
	if !result.Valid {
		return "", fmt.Errorf("token invalid")
	}
	return result.Email, nil
}

func (h *Handler) withServiceAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !validServiceKey(r.Header.Get("X-Scheduler-Key"), h.cfg.ServiceKey) {
			writeError(w, http.StatusUnauthorized, "invalid service key")
			return
		}
		next(w, r)
	}
}

// ── Health ────────────────────────────────────────────────────────────────────

func (h *Handler) Health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// ── List ──────────────────────────────────────────────────────────────────────

// GET /schedules?conversationId={id}  OR  GET /schedules?workflowId={id}
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	h.withAuth(func(w http.ResponseWriter, r *http.Request) {
		convID := r.URL.Query().Get("conversationId")
		wfID := r.URL.Query().Get("workflowId")
		if convID == "" && wfID == "" {
			writeError(w, http.StatusBadRequest, "conversationId or workflowId is required")
			return
		}
		uid := r.Context().Value(uuidKey).(string)

		var schedules []*model.Schedule
		var err error
		if wfID != "" {
			schedules, err = h.st.ListByWorkflow(uid, wfID)
		} else {
			schedules, err = h.st.ListByConversation(uid, convID)
		}
		if err != nil {
			log.Printf("[handler] list error: %v", err)
			writeError(w, http.StatusInternalServerError, "failed to list schedules")
			return
		}

		out := make([]model.Schedule, 0, len(schedules))
		for _, sc := range schedules {
			enrichSchedule(sc, h.st)
			out = append(out, *sc)
		}
		writeJSON(w, http.StatusOK, out)
	})(w, r)
}

// ── Create ────────────────────────────────────────────────────────────────────

// POST /schedules
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	h.withAuth(func(w http.ResponseWriter, r *http.Request) {
		uid := r.Context().Value(uuidKey).(string)

		body, err := io.ReadAll(io.LimitReader(r.Body, 32*1024))
		if err != nil {
			writeError(w, http.StatusBadRequest, "cannot read body")
			return
		}
		var req model.CreateRequest
		if err := json.Unmarshal(body, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		// Either conversation or workflow schedule
		if req.WorkflowID != "" {
			if req.WorkflowInput == "" {
				writeError(w, http.StatusBadRequest, "workflowInput is required for workflow schedules")
				return
			}
		} else {
			if req.ConversationID == "" || req.Message == "" {
				writeError(w, http.StatusBadRequest, "conversationId and message are required")
				return
			}
		}
		if req.TopK <= 0 {
			req.TopK = 5
		}
		if req.Timezone == "" {
			req.Timezone = "UTC"
		}

		sc := &model.Schedule{
			ID:               newID(),
			ConversationID:   req.ConversationID,
			WorkflowID:       req.WorkflowID,
			WorkflowInput:    req.WorkflowInput,
			OwnerUuid:        uid,
			Message:          req.Message,
			CronExpr:         model.BuildCronExpr(req.CronMinute, req.CronHour, req.CronDay, req.CronMonth, req.CronWeekday),
			Timezone:         req.Timezone,
			TopK:             req.TopK,
			UseKnowledgeBase: req.UseKnowledgeBase,
			UseWebSearch:     req.UseWebSearch,
			Enabled:          true,
			CreatedAt:        time.Now().UTC(),
		}

		if err := h.st.Create(sc); err != nil {
			log.Printf("[handler] create db error: %v", err)
			writeError(w, http.StatusInternalServerError, "failed to create schedule")
			return
		}
		if err := h.mgr.Add(sc); err != nil {
			log.Printf("[handler] register cron error: %v", err)
			_ = h.st.Delete(sc.ID) // rollback
			writeError(w, http.StatusInternalServerError, "failed to register schedule")
			return
		}

		sc.NextRunAt = nextRunTime(sc.CronExpr, sc.Timezone)
		writeJSON(w, http.StatusCreated, sc)
	})(w, r)
}

// ── Update ────────────────────────────────────────────────────────────────────

// PATCH /schedules/{id}
func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	h.withAuth(func(w http.ResponseWriter, r *http.Request) {
		uid := r.Context().Value(uuidKey).(string)
		id := r.PathValue("id")

		sc, err := h.st.GetByID(id)
		if err == sql.ErrNoRows {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to fetch schedule")
			return
		}
		if sc.OwnerUuid != uid {
			writeError(w, http.StatusForbidden, "not the owner")
			return
		}

		body, _ := io.ReadAll(io.LimitReader(r.Body, 32*1024))
		var req model.UpdateRequest
		if err := json.Unmarshal(body, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}

		if req.Message != nil {
			sc.Message = *req.Message
		}
		if req.TopK != nil {
			sc.TopK = *req.TopK
		}
		if req.UseKnowledgeBase != nil {
			sc.UseKnowledgeBase = *req.UseKnowledgeBase
		}
		if req.UseWebSearch != nil {
			sc.UseWebSearch = *req.UseWebSearch
		}
		if req.Enabled != nil {
			sc.Enabled = *req.Enabled
		}
		if req.Timezone != nil {
			sc.Timezone = *req.Timezone
		}

		// Merge cron fields into the existing expression
		parts := strings.Fields(sc.CronExpr)
		for len(parts) < 5 {
			parts = append(parts, "*")
		}
		if req.CronMinute != nil {
			parts[0] = *req.CronMinute
		}
		if req.CronHour != nil {
			parts[1] = *req.CronHour
		}
		if req.CronDay != nil {
			parts[2] = *req.CronDay
		}
		if req.CronMonth != nil {
			parts[3] = *req.CronMonth
		}
		if req.CronWeekday != nil {
			parts[4] = *req.CronWeekday
		}
		sc.CronExpr = strings.Join(parts, " ")

		if err := h.st.Update(sc); err != nil {
			log.Printf("[handler] update db error id=%s: %v", id, err)
			writeError(w, http.StatusInternalServerError, "failed to update schedule")
			return
		}
		if err := h.mgr.Update(sc); err != nil {
			log.Printf("[handler] update cron error id=%s: %v", id, err)
		}

		sc.NextRunAt = nextRunTime(sc.CronExpr, sc.Timezone)
		sc.LastRunAt = h.st.LastRunTime(sc.ID)
		writeJSON(w, http.StatusOK, sc)
	})(w, r)
}

// ── Delete ────────────────────────────────────────────────────────────────────

// DELETE /schedules/{id}
func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	h.withAuth(func(w http.ResponseWriter, r *http.Request) {
		uid := r.Context().Value(uuidKey).(string)
		id := r.PathValue("id")

		sc, err := h.st.GetByID(id)
		if err == sql.ErrNoRows {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to fetch schedule")
			return
		}
		if sc.OwnerUuid != uid {
			writeError(w, http.StatusForbidden, "not the owner")
			return
		}

		h.mgr.Remove(id)
		if err := h.st.Delete(id); err != nil {
			log.Printf("[handler] delete db error id=%s: %v", id, err)
			writeError(w, http.StatusInternalServerError, "failed to delete schedule")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})(w, r)
}

// ── Runs ──────────────────────────────────────────────────────────────────────

// GET /schedules/{id}/runs
func (h *Handler) ListRuns(w http.ResponseWriter, r *http.Request) {
	h.withAuth(func(w http.ResponseWriter, r *http.Request) {
		uid := r.Context().Value(uuidKey).(string)
		id := r.PathValue("id")

		sc, err := h.st.GetByID(id)
		if err == sql.ErrNoRows {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to fetch schedule")
			return
		}
		if sc.OwnerUuid != uid {
			writeError(w, http.StatusForbidden, "not the owner")
			return
		}

		runs, err := h.st.ListRuns(id)
		if err != nil {
			log.Printf("[handler] list runs error id=%s: %v", id, err)
			writeError(w, http.StatusInternalServerError, "failed to list runs")
			return
		}
		if runs == nil {
			runs = []model.ScheduleRun{}
		}
		writeJSON(w, http.StatusOK, runs)
	})(w, r)
}

// ── Internal endpoints (service-key auth, used by Spring Boot workflow engine) ─

// POST /internal/schedules
func (h *Handler) InternalCreate(w http.ResponseWriter, r *http.Request) {
	h.withServiceAuth(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 32*1024))
		if err != nil {
			writeError(w, http.StatusBadRequest, "cannot read body")
			return
		}
		var req model.InternalCreateRequest
		if err := json.Unmarshal(body, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if req.OwnerUuid == "" {
			writeError(w, http.StatusBadRequest, "ownerUuid is required")
			return
		}
		if req.WorkflowID != "" {
			if req.WorkflowInput == "" {
				writeError(w, http.StatusBadRequest, "workflowInput is required for workflow schedules")
				return
			}
		} else if req.ConversationID == "" || req.Message == "" {
			writeError(w, http.StatusBadRequest, "conversationId and message are required")
			return
		}
		if req.TopK <= 0 {
			req.TopK = 5
		}
		if req.Timezone == "" {
			req.Timezone = "UTC"
		}
		if req.CronExpr == "" {
			req.CronExpr = "0 9 * * *"
		}

		sc := &model.Schedule{
			ID:               newID(),
			ConversationID:   req.ConversationID,
			WorkflowID:       req.WorkflowID,
			WorkflowInput:    req.WorkflowInput,
			OwnerUuid:        req.OwnerUuid,
			Message:          req.Message,
			CronExpr:         req.CronExpr,
			Timezone:         req.Timezone,
			TopK:             req.TopK,
			UseKnowledgeBase: req.UseKnowledgeBase,
			UseWebSearch:     req.UseWebSearch,
			Enabled:          true,
			CreatedAt:        time.Now().UTC(),
		}

		if err := h.st.Create(sc); err != nil {
			log.Printf("[handler] internal create db error: %v", err)
			writeError(w, http.StatusInternalServerError, "failed to create schedule")
			return
		}
		if err := h.mgr.Add(sc); err != nil {
			log.Printf("[handler] internal register cron error: %v", err)
			_ = h.st.Delete(sc.ID)
			writeError(w, http.StatusInternalServerError, "failed to register schedule")
			return
		}

		sc.NextRunAt = nextRunTime(sc.CronExpr, sc.Timezone)
		writeJSON(w, http.StatusCreated, sc)
	})(w, r)
}

// GET /internal/schedules?conversationId={id}&ownerUuid={uuid}
func (h *Handler) InternalList(w http.ResponseWriter, r *http.Request) {
	h.withServiceAuth(func(w http.ResponseWriter, r *http.Request) {
		convID := r.URL.Query().Get("conversationId")
		ownerUuid := r.URL.Query().Get("ownerUuid")
		if convID == "" {
			writeError(w, http.StatusBadRequest, "conversationId is required")
			return
		}

		schedules, err := h.st.ListByOwner(ownerUuid, convID)
		if err != nil {
			log.Printf("[handler] internal list error: %v", err)
			writeError(w, http.StatusInternalServerError, "failed to list schedules")
			return
		}

		out := make([]model.Schedule, 0, len(schedules))
		for _, sc := range schedules {
			enrichSchedule(sc, h.st)
			out = append(out, *sc)
		}
		writeJSON(w, http.StatusOK, out)
	})(w, r)
}

// DELETE /internal/schedules/{id}?ownerUuid={uuid}
func (h *Handler) InternalDelete(w http.ResponseWriter, r *http.Request) {
	h.withServiceAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		ownerUuid := r.URL.Query().Get("ownerUuid")

		sc, err := h.st.GetByID(id)
		if err == sql.ErrNoRows {
			writeError(w, http.StatusNotFound, "schedule not found")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to fetch schedule")
			return
		}
		if ownerUuid != "" && sc.OwnerUuid != ownerUuid {
			writeError(w, http.StatusForbidden, "not the owner")
			return
		}

		h.mgr.Remove(id)
		if err := h.st.Delete(id); err != nil {
			log.Printf("[handler] internal delete error id=%s: %v", id, err)
			writeError(w, http.StatusInternalServerError, "failed to delete schedule")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})(w, r)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// enrichSchedule populates NextRunAt and LastRunAt on a schedule in-place.
func enrichSchedule(sc *model.Schedule, st *store.Store) {
	sc.NextRunAt = nextRunTime(sc.CronExpr, sc.Timezone)
	sc.LastRunAt = st.LastRunTime(sc.ID)
}

// nextRunTime computes the next cron firing time using the 5-field cron expression.
func nextRunTime(cronExpr, timezone string) *time.Time {
	loc := time.UTC
	if timezone != "" && timezone != "UTC" {
		if l, err := time.LoadLocation(timezone); err == nil {
			loc = l
		}
	}
	parser := cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow)
	schedule, err := parser.Parse(cronExpr)
	if err != nil {
		return nil
	}
	next := schedule.Next(time.Now().In(loc))
	return &next
}

// newID generates a random UUID v4 string.
func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// validServiceKey compares in constant time and fails closed when the configured
// key is empty (an absent header would otherwise match an empty key).
func validServiceKey(provided, expected string) bool {
	return expected != "" && subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}
