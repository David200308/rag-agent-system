package com.agentsystem.sandbox.service.impl;

import com.agentsystem.sandbox.service.SandboxLiveService;
import com.agentsystem.sandbox.service.SandboxService;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.redisson.api.RTopic;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.StringCodec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Events travel over a Redis topic, so a viewer connected to one backend instance sees commands
 * executed by another, and the most recent ones are kept in a short-lived Redis list so a viewer
 * who connects (or reconnects) mid-command still gets the whole picture.
 *
 * Broadcasting is best effort: a Redis failure never affects the command being run.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class SandboxLiveServiceImpl implements SandboxLiveService {

    private static final String TOPIC          = "sandbox:live";
    private static final String HISTORY_PREFIX = "sandbox:live:history:";

    private static final int      MAX_HISTORY_EVENTS = 500;
    private static final Duration HISTORY_TTL        = Duration.ofHours(1);
    /** Output is batched into one event per interval rather than one per write. */
    private static final long     FLUSH_INTERVAL_MS  = 250;
    /** Output broadcast per command; the agent itself still receives all of it. */
    private static final int      MAX_OUTPUT_CHARS   = 64 * 1024;
    private static final int      MAX_COMMAND_CHARS  = 4_000;

    /** EventSource reconnects by itself when this elapses, which also re-checks auth and ownership. */
    private static final long EMITTER_TIMEOUT_MS = 10 * 60 * 1000L;
    private static final long HEARTBEAT_SECONDS  = 15;
    private static final int  MAX_PENDING_EVENTS = 1_000;

    enum Type { START, OUTPUT, END }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record LiveEvent(String id, String sandboxId, String execId, Type type, long at,
                     String source, String command, String data,
                     Integer exitCode, String error) {}

    private record Pending(String id, String json) {}

    private final SandboxService      sandboxService;
    private final RedissonClient      redisson;
    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper        objectMapper;

    @Value("${sandbox.exec-timeout-seconds:30}")
    private int execTimeoutSeconds;

    private final Map<String, Set<Viewer>> viewers = new ConcurrentHashMap<>();

    private RTopic topic;
    private int    listenerId;

    @PostConstruct
    void init() {
        topic = redisson.getTopic(TOPIC, StringCodec.INSTANCE);
        listenerId = topic.addListener(String.class, (channel, json) -> dispatch(json));
    }

    @PreDestroy
    void shutdown() {
        topic.removeListener(listenerId);
        viewers.values().forEach(set -> set.forEach(Viewer::close));
    }

    // ── Executing ─────────────────────────────────────────────────────────────

    @Override
    public String exec(String sandboxId, String containerId, String source, String command) {
        Broadcast live = new Broadcast(sandboxId);
        live.start(source, command);
        try {
            String result = sandboxService.exec(containerId, command, live);
            // No exit code means the command never completed (timeout, docker failure) and the
            // result is the explanation rather than output that has already been streamed.
            live.end(live.exitCode == null ? result : null);
            return result;
        } catch (RuntimeException e) {
            live.end(e.getMessage());
            throw e;
        }
    }

    /** Batches one command's output and publishes its events in order. */
    private final class Broadcast implements SandboxService.ExecListener {
        private final String        sandboxId;
        private final String        execId = UUID.randomUUID().toString();
        private final StringBuilder buffer = new StringBuilder();
        private int                 sent;
        private boolean             finished;
        private volatile Integer    exitCode;

        Broadcast(String sandboxId) { this.sandboxId = sandboxId; }

        void start(String source, String command) {
            String shown = command == null ? "" : command;
            if (shown.length() > MAX_COMMAND_CHARS) shown = shown.substring(0, MAX_COMMAND_CHARS) + "…";
            publish(new LiveEvent(newId(), sandboxId, execId, Type.START, now(), source, shown, null, null, null));
            Thread.ofVirtual().name("sandbox-live-flush").start(() -> {
                try {
                    while (true) {
                        Thread.sleep(FLUSH_INTERVAL_MS);
                        if (!flush()) return;
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
        }

        @Override
        public synchronized void onOutput(String chunk) {
            if (finished || sent >= MAX_OUTPUT_CHARS) return;
            int room = MAX_OUTPUT_CHARS - sent;
            if (chunk.length() > room) {
                buffer.append(chunk, 0, room).append("\n[output truncated in live view]\n");
                sent = MAX_OUTPUT_CHARS;
            } else {
                buffer.append(chunk);
                sent += chunk.length();
            }
        }

        @Override
        public void onExit(int code) { exitCode = code; }

        /** @return false once the command has ended */
        private synchronized boolean flush() {
            if (!buffer.isEmpty()) {
                String data = buffer.toString();
                buffer.setLength(0);
                publish(new LiveEvent(newId(), sandboxId, execId, Type.OUTPUT, now(), null, null, data, null, null));
            }
            return !finished;
        }

        synchronized void end(String error) {
            flush();
            finished = true;
            publish(new LiveEvent(newId(), sandboxId, execId, Type.END, now(), null, null, null, exitCode, error));
        }
    }

    private void publish(LiveEvent event) {
        try {
            String json = objectMapper.writeValueAsString(event);
            String key  = HISTORY_PREFIX + event.sandboxId();
            redisTemplate.opsForList().rightPush(key, json);
            redisTemplate.opsForList().trim(key, -MAX_HISTORY_EVENTS, -1);
            redisTemplate.expire(key, HISTORY_TTL);
            topic.publish(json);
        } catch (Exception e) {
            log.warn("[SandboxLive] Could not broadcast {} for sandbox {}: {}",
                    event.type(), event.sandboxId(), e.getMessage());
        }
    }

    // ── Watching ──────────────────────────────────────────────────────────────

    @Override
    public SseEmitter subscribe(String sandboxId) {
        Viewer viewer = new Viewer(sandboxId, new SseEmitter(EMITTER_TIMEOUT_MS));
        // Registered before the history is read, so nothing published in between is missed;
        // the viewer drops the overlap by event id.
        viewers.compute(sandboxId, (id, set) -> {
            Set<Viewer> s = set != null ? set : new CopyOnWriteArraySet<>();
            s.add(viewer);
            return s;
        });
        viewer.emitter.onCompletion(viewer::close);
        viewer.emitter.onError(e -> viewer.close());
        viewer.emitter.onTimeout(() -> {
            viewer.close();
            viewer.emitter.complete();
        });
        viewer.thread = Thread.ofVirtual().name("sandbox-live-viewer").start(viewer::run);
        return viewer.emitter;
    }

    @Override
    public void forget(String sandboxId) {
        try {
            redisTemplate.delete(HISTORY_PREFIX + sandboxId);
        } catch (Exception e) {
            log.warn("[SandboxLive] Could not clear history of sandbox {}: {}", sandboxId, e.getMessage());
        }
    }

    void dispatch(String json) {
        try {
            LiveEvent event = objectMapper.readValue(json, LiveEvent.class);
            Set<Viewer> watching = viewers.get(event.sandboxId());
            if (watching != null) watching.forEach(v -> v.offer(new Pending(event.id(), json)));
        } catch (Exception e) {
            log.warn("[SandboxLive] Dropped unreadable event: {}", e.getMessage());
        }
    }

    List<LiveEvent> history(String sandboxId) {
        List<String> raw = redisTemplate.opsForList().range(HISTORY_PREFIX + sandboxId, 0, -1);
        Map<String, LiveEvent> running = new LinkedHashMap<>();
        List<LiveEvent> events = new ArrayList<>();
        for (String json : raw == null ? List.<String>of() : raw) {
            try {
                LiveEvent event = objectMapper.readValue(json, LiveEvent.class);
                events.add(event);
                if (event.type() == Type.START) running.put(event.execId(), event);
                if (event.type() == Type.END)   running.remove(event.execId());
            } catch (Exception e) {
                log.debug("[SandboxLive] Skipping unreadable history entry: {}", e.getMessage());
            }
        }
        // A backend that died mid-command never published its END; don't show it running forever.
        long staleBefore = now() - TimeUnit.SECONDS.toMillis(execTimeoutSeconds + 30L);
        running.values().stream().filter(s -> s.at() < staleBefore).forEach(s ->
                events.add(new LiveEvent(newId(), sandboxId, s.execId(), Type.END, s.at(),
                        null, null, null, null, "Interrupted")));
        return events;
    }

    /** One connected browser. Sends from its own thread so a slow client can't stall the others. */
    private final class Viewer {
        private final String                 sandboxId;
        private final SseEmitter             emitter;
        private final BlockingQueue<Pending> queue = new LinkedBlockingQueue<>(MAX_PENDING_EVENTS);
        private volatile boolean             closed;
        private volatile Thread              thread;

        Viewer(String sandboxId, SseEmitter emitter) {
            this.sandboxId = sandboxId;
            this.emitter   = emitter;
        }

        void offer(Pending event) {
            // Too far behind to catch up: end the stream, the browser reconnects to a new snapshot.
            if (!queue.offer(event)) close();
        }

        void run() {
            try {
                List<LiveEvent> recent = history(sandboxId);
                Set<String> alreadySent = new HashSet<>();
                recent.forEach(e -> alreadySent.add(e.id()));
                emitter.send(SseEmitter.event().name("snapshot").data(objectMapper.writeValueAsString(recent)));

                while (!closed) {
                    Pending next = queue.poll(HEARTBEAT_SECONDS, TimeUnit.SECONDS);
                    if (next == null) {
                        emitter.send(SseEmitter.event().comment("ping")); // notices closed browsers
                    } else if (!alreadySent.remove(next.id())) {
                        emitter.send(SseEmitter.event().name("activity").data(next.json()));
                    }
                }
            } catch (InterruptedException e) {
                // closed while waiting
            } catch (Exception e) {
                log.debug("[SandboxLive] Viewer of {} gone: {}", sandboxId, e.getMessage());
            } finally {
                close();
                emitter.complete();
            }
        }

        void close() {
            if (closed) return;
            closed = true;
            viewers.computeIfPresent(sandboxId, (id, set) -> {
                set.remove(this);
                return set.isEmpty() ? null : set;
            });
            Thread t = thread;
            if (t != null && t != Thread.currentThread()) t.interrupt();
        }
    }

    private static String newId() { return UUID.randomUUID().toString(); }
    private static long   now()   { return System.currentTimeMillis(); }
}
