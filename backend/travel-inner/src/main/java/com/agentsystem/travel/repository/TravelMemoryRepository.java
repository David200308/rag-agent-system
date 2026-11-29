package com.agentsystem.travel.repository;

import com.agentsystem.travel.entity.TravelMemory;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface TravelMemoryRepository extends JpaRepository<TravelMemory, String> {

    List<TravelMemory> findByTripIdAndOwnerUuidOrderByCreatedAtAsc(String tripId, String ownerUuid);

    Optional<TravelMemory> findByIdAndTripIdAndOwnerUuid(String id, String tripId, String ownerUuid);

    long countByTripIdAndOwnerUuid(String tripId, String ownerUuid);

    void deleteByTripIdAndOwnerUuid(String tripId, String ownerUuid);
}
