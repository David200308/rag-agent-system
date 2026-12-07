package com.agentsystem.travel.repository;

import com.agentsystem.travel.entity.TravelShare;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface TravelShareRepository extends JpaRepository<TravelShare, String> {

    List<TravelShare> findByTripIdAndOwnerUuidOrderByCreatedAtAsc(String tripId, String ownerUuid);

    Optional<TravelShare> findByIdAndTripIdAndOwnerUuid(String id, String tripId, String ownerUuid);

    Optional<TravelShare> findByTripIdAndGranteeUuid(String tripId, String granteeUuid);

    List<TravelShare> findByGranteeUuid(String granteeUuid);

    long countByTripIdAndOwnerUuid(String tripId, String ownerUuid);

    void deleteByTripIdAndOwnerUuid(String tripId, String ownerUuid);
}
