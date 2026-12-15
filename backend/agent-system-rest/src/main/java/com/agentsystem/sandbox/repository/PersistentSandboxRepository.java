package com.agentsystem.sandbox.repository;

import com.agentsystem.sandbox.entity.PersistentSandbox;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface PersistentSandboxRepository extends JpaRepository<PersistentSandbox, String> {

    List<PersistentSandbox> findByOwnerUuidOrderByCreatedAtDesc(String ownerUuid);

    Optional<PersistentSandbox> findFirstByContainerId(String containerId);

    long countByOwnerUuid(String ownerUuid);
}
