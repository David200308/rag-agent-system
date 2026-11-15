package com.agentsystem.connector.service.impl;

import com.agentsystem.connector.service.GoogleDocsService;

import com.agentsystem.connector.service.ConnectorTokenStore;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.List;
import java.util.Map;

/**
 * Creates Google Docs documents using the stored OAuth token.
 *
 * Flow:
 *  1. Load the user's unexpired token (Redis → MySQL); expired = not connected.
 *  2. POST https://docs.googleapis.com/v1/documents  → get documentId.
 *  3. POST batchUpdate to insert the text content.
 *  4. Return the public edit URL.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GoogleDocsServiceImpl implements GoogleDocsService {

    private static final String DOCS_BASE     = "https://docs.googleapis.com/v1/documents";

    private final ConnectorTokenStore      tokenStore;
    private final RestClient.Builder        restClientBuilder;

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Create a new Google Doc with the given title and plain-text content.
     *
     * @param title      document title
     * @param content    body text (may contain newlines)
     * @param ownerUuid the user whose token to use; {@code ""} when auth is disabled
     * @return the document's browser URL (https://docs.google.com/document/d/{id}/edit)
     */
    @Override
    public String createDocument(String title, String content, String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        String token = resolveAccessToken(uuid, orgId);

        // ── Step 1: create an empty document ────────────────────────────────
        CreateDocResponse created = restClientBuilder.build()
                .post()
                .uri(DOCS_BASE)
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer " + token)
                .body(Map.of("title", title))
                .retrieve()
                .body(CreateDocResponse.class);

        if (created == null || created.documentId() == null) {
            throw new IllegalStateException("Google Docs API returned no documentId");
        }
        String docId = created.documentId();
        log.info("[GoogleDocsService] Created doc {} for {}", docId, uuid);

        // ── Step 2: insert content via batchUpdate ───────────────────────────
        // The document starts with one empty paragraph at index 0..1.
        // Inserting at index 1 places our text just before the trailing newline.
        if (content != null && !content.isBlank()) {
            Map<String, Object> batchBody = Map.of(
                    "requests", List.of(Map.of(
                            "insertText", Map.of(
                                    "location", Map.of("index", 1),
                                    "text", content
                            )
                    ))
            );
            restClientBuilder.build()
                    .post()
                    .uri(DOCS_BASE + "/" + docId + ":batchUpdate")
                    .contentType(MediaType.APPLICATION_JSON)
                    .header("Authorization", "Bearer " + token)
                    .body(batchBody)
                    .retrieve()
                    .toBodilessEntity();
        }

        String url = "https://docs.google.com/document/d/" + docId + "/edit";
        log.info("[GoogleDocsService] Document ready: {}", url);
        return url;
    }

    /**
     * Reads the plain-text content of an existing Google Doc.
     *
     * @param docUrl     the browser URL or document ID of the Google Doc
     * @param ownerUuid the user whose token to use
     * @return the document title and body text concatenated
     */
    @Override
    public String readDocument(String docUrl, String ownerUuid, String orgId) {
        String uuid  = ownerUuid != null ? ownerUuid : "";
        String token  = resolveAccessToken(uuid, orgId);
        String docId  = extractDocId(docUrl);

        DocContent doc = restClientBuilder.build()
                .get()
                .uri(DOCS_BASE + "/" + docId)
                .header("Authorization", "Bearer " + token)
                .retrieve()
                .body(DocContent.class);

        if (doc == null) throw new IllegalStateException("Empty response from Google Docs API");

        StringBuilder sb = new StringBuilder();
        if (doc.title() != null) sb.append("# ").append(doc.title()).append("\n\n");
        if (doc.body() != null && doc.body().content() != null) {
            for (StructuralElement el : doc.body().content()) {
                if (el.paragraph() != null && el.paragraph().elements() != null) {
                    for (ParagraphElement pe : el.paragraph().elements()) {
                        if (pe.textRun() != null && pe.textRun().content() != null) {
                            sb.append(pe.textRun().content());
                        }
                    }
                }
            }
        }
        log.info("[GoogleDocsService] Read doc {} ({} chars)", docId, sb.length());
        return sb.toString();
    }

    private static String extractDocId(String input) {
        // Accept a full URL like https://docs.google.com/document/d/{id}/edit or bare ID
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("/document/d/([a-zA-Z0-9_-]+)")
                .matcher(input);
        return m.find() ? m.group(1) : input.trim();
    }

    /** Returns true if the user has an unexpired Google token. */
    @Override
    public boolean isConnected(String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        return tokenStore.findValid("google", uuid, orgId).isPresent();
    }

    // ── Token management ──────────────────────────────────────────────────────

    /** Valid (unexpired) access token from Redis → MySQL; tokens are never refreshed. */
    private String resolveAccessToken(String uuid, String orgId) {
        return tokenStore.requireGoogleAccessToken(uuid, orgId);
    }

    // ── DTOs ─────────────────────────────────────────────────────────────────

    @JsonIgnoreProperties(ignoreUnknown = true)
    record CreateDocResponse(
            @JsonProperty("documentId") String documentId,
            @JsonProperty("title")      String title
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record DocContent(
            @JsonProperty("title") String title,
            @JsonProperty("body")  DocBody body
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record DocBody(
            @JsonProperty("content") List<StructuralElement> content
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record StructuralElement(
            @JsonProperty("paragraph") Paragraph paragraph
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Paragraph(
            @JsonProperty("elements") List<ParagraphElement> elements
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ParagraphElement(
            @JsonProperty("textRun") TextRun textRun
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record TextRun(
            @JsonProperty("content") String content
    ) {}
}
