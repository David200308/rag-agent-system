package com.agentsystem.travel.repository;

import com.agentsystem.travel.entity.TravelFile;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;

public interface TravelFileRepository extends JpaRepository<TravelFile, String> {

    List<TravelFile> findByTripIdAndOwnerUuidOrderByCreatedAtDesc(String tripId, String ownerUuid);

    Optional<TravelFile> findByIdAndTripIdAndOwnerUuid(String id, String tripId, String ownerUuid);

    long countByTripIdAndOwnerUuid(String tripId, String ownerUuid);

    @Query("SELECT DISTINCT f.category FROM TravelFile f " +
           "WHERE f.ownerUuid = :ownerUuid AND f.category IS NOT NULL ORDER BY f.category")
    List<String> findDistinctCategoriesByOwnerUuid(@Param("ownerUuid") String ownerUuid);

    void deleteByTripIdAndOwnerUuid(String tripId, String ownerUuid);
}
