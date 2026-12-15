package com.agentsystem.sandbox.service.impl;

import com.agentsystem.sandbox.entity.PersistentSandbox;
import com.agentsystem.sandbox.repository.PersistentSandboxRepository;
import com.agentsystem.sandbox.service.PersistentSandboxService;
import com.agentsystem.sandbox.service.SandboxLiveService;
import com.agentsystem.sandbox.service.SandboxService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

@Slf4j
@Service
@RequiredArgsConstructor
public class PersistentSandboxServiceImpl implements PersistentSandboxService {

    private final PersistentSandboxRepository sandboxRepo;
    private final SandboxService              sandboxService;
    private final SandboxLiveService          liveService;

    /** Largest file the file browser will open or download. */
    private static final int MAX_FILE_BYTES = 10 * 1024 * 1024;

    @Value("${sandbox.persistent.max-per-user:1}")
    private int maxPerUser;

    @Override
    public List<PersistentSandbox> list(String ownerUuid) {
        List<PersistentSandbox> sandboxes = sandboxRepo.findByOwnerUuidOrderByCreatedAtDesc(ownerUuid);
        // The watchdog can remove a container out from under us (resource limit exceeded), which
        // otherwise leaves the row claiming RUNNING forever. Surface it as STOPPED so the UI offers
        // Start, which recreates the container.
        for (PersistentSandbox sandbox : sandboxes) {
            if (sandbox.getStatus() == PersistentSandbox.Status.RUNNING
                    && !sandboxService.containerExists(sandbox.getContainerId())) {
                log.warn("[PersistentSandbox {}] Container {} is gone — marking STOPPED",
                        shortId(sandbox.getId()), sandbox.getContainerId());
                sandbox.setStatus(PersistentSandbox.Status.STOPPED);
                sandboxRepo.save(sandbox);
            }
        }
        return sandboxes;
    }

    @Override
    public Quota quota(String ownerUuid) {
        return new Quota(sandboxRepo.countByOwnerUuid(ownerUuid), maxPerUser);
    }

    @Transactional
    @Override
    public PersistentSandbox create(String ownerUuid, String name, boolean network) {
        if (sandboxRepo.countByOwnerUuid(ownerUuid) >= maxPerUser) {
            throw new IllegalStateException(
                    "Sandbox quota reached (" + maxPerUser + " per user). Remove an existing sandbox first.");
        }

        String id = UUID.randomUUID().toString();
        Consumer<String> logger = msg -> log.info("[PersistentSandbox {}] {}", shortId(id), msg);
        String containerId = network
                ? sandboxService.createSandboxWithNetwork(id, logger)
                : sandboxService.createSandbox(id, logger);

        PersistentSandbox sandbox = new PersistentSandbox(id, ownerUuid,
                (name == null || name.isBlank()) ? "sandbox-" + shortId(id) : name, network);
        sandbox.setContainerId(containerId);
        sandbox.setStatus(PersistentSandbox.Status.RUNNING);
        return sandboxRepo.save(sandbox);
    }

    @Override
    public PersistentSandbox get(String id, String ownerUuid) {
        return require(id, ownerUuid);
    }

    @Override
    public SandboxService.DirectoryListing listDirectory(String id, String ownerUuid, String path) {
        return sandboxService.listDirectory(requireRunning(id, ownerUuid).getContainerId(), path);
    }

    @Override
    public byte[] readFile(String id, String ownerUuid, String path) {
        return sandboxService.readFile(requireRunning(id, ownerUuid).getContainerId(), path, MAX_FILE_BYTES);
    }

    @Override
    public String exec(String containerId, String source, String command) {
        // Sandboxing disabled: there is no container, and a null lookup would match every row without one.
        if (containerId == null || containerId.isBlank()) return sandboxService.exec(containerId, command);
        return sandboxRepo.findFirstByContainerId(containerId)
                .map(sandbox -> liveService.exec(sandbox.getId(), containerId, source, command))
                .orElseGet(() -> sandboxService.exec(containerId, command));
    }

    @Transactional
    @Override
    public PersistentSandbox stop(String id, String ownerUuid) {
        PersistentSandbox sandbox = require(id, ownerUuid);
        if (sandbox.getStatus() == PersistentSandbox.Status.STOPPED) return sandbox;
        sandboxService.suspend(sandbox.getContainerId());
        sandbox.setStatus(PersistentSandbox.Status.STOPPED);
        return sandboxRepo.save(sandbox);
    }

    @Transactional
    @Override
    public PersistentSandbox restart(String id, String ownerUuid) {
        PersistentSandbox sandbox = require(id, ownerUuid);
        if (!sandboxService.containerExists(sandbox.getContainerId())) {
            recreateContainer(sandbox);
            return sandboxRepo.save(sandbox);
        }
        if (sandbox.getStatus() == PersistentSandbox.Status.RUNNING) {
            sandboxService.suspend(sandbox.getContainerId());
        }
        sandboxService.resume(id, sandbox.getContainerId());
        sandbox.setStatus(PersistentSandbox.Status.RUNNING);
        return sandboxRepo.save(sandbox);
    }

    @Override
    public void clear(String id, String ownerUuid) {
        PersistentSandbox sandbox = require(id, ownerUuid);
        if (sandbox.getStatus() != PersistentSandbox.Status.RUNNING) {
            throw new IllegalStateException("Sandbox must be running to clear its workspace.");
        }
        sandboxService.recycleSandbox(sandbox.getContainerId());
    }

    @Transactional
    @Override
    public void remove(String id, String ownerUuid) {
        PersistentSandbox sandbox = require(id, ownerUuid);
        sandboxService.destroySandbox(sandbox.getContainerId());
        sandboxRepo.delete(sandbox);
        liveService.forget(id);
    }

    @Transactional
    @Override
    public PersistentSandbox acquireForRun(String id, String ownerUuid, Consumer<String> logger) {
        PersistentSandbox sandbox = sandboxRepo.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Sandbox not found: " + id));
        if (!sandbox.getOwnerUuid().equals(ownerUuid)) {
            throw new SecurityException("Not the owner of the attached sandbox.");
        }
        if (!sandboxService.containerExists(sandbox.getContainerId())) {
            sandbox.setStatus(PersistentSandbox.Status.STOPPED);
            sandboxRepo.save(sandbox);
            throw new IllegalStateException("Sandbox " + sandbox.getName() + " was terminated (its container "
                    + "no longer exists, e.g. killed for exceeding resource limits). Start it again from "
                    + "Sandbox Management — that creates a fresh container with an empty /workspace.");
        }
        if (sandbox.getStatus() == PersistentSandbox.Status.STOPPED) {
            logger.accept("Resuming attached persistent sandbox " + sandbox.getName() + "…");
            sandboxService.resume(id, sandbox.getContainerId());
            sandbox.setStatus(PersistentSandbox.Status.RUNNING);
            sandbox = sandboxRepo.save(sandbox);
        }
        return sandbox;
    }

    /**
     * Replaces a vanished container with a fresh one. destroySandbox() on the dead id clears its
     * watchdog/suspend markers and releases the slot it still held, so create can re-acquire one.
     */
    private void recreateContainer(PersistentSandbox sandbox) {
        String id = sandbox.getId();
        Consumer<String> logger = msg -> log.info("[PersistentSandbox {}] {}", shortId(id), msg);
        logger.accept("Container " + sandbox.getContainerId() + " is gone — recreating");
        sandboxService.destroySandbox(sandbox.getContainerId());
        String containerId = sandbox.isNetworkEnabled()
                ? sandboxService.createSandboxWithNetwork(id, logger)
                : sandboxService.createSandbox(id, logger);
        sandbox.setContainerId(containerId);
        sandbox.setStatus(PersistentSandbox.Status.RUNNING);
    }

    private PersistentSandbox requireRunning(String id, String ownerUuid) {
        PersistentSandbox sandbox = require(id, ownerUuid);
        if (sandbox.getStatus() != PersistentSandbox.Status.RUNNING) {
            throw new IllegalStateException("Start the sandbox to browse its files.");
        }
        return sandbox;
    }

    private PersistentSandbox require(String id, String ownerUuid) {
        PersistentSandbox sandbox = sandboxRepo.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Sandbox not found: " + id));
        if (!sandbox.getOwnerUuid().equals(ownerUuid)) {
            throw new SecurityException("Only the owner can manage this sandbox.");
        }
        return sandbox;
    }

    private String shortId(String id) {
        return id.length() > 8 ? id.substring(0, 8) : id;
    }
}
