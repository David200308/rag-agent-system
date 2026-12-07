package com.agentsystem.travel;

import com.agentsystem.travel.TravelInnerClient.TripAccess;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.Optional;

/**
 * Decides what a signed-in user may do with a trip — as its owner, or as someone the owner
 * shared it with — and returns the identity to act as.
 *
 * <p>Trip data and its stored objects all belong to the owner, so a permitted grantee's
 * request is forwarded to travel-inner/storage-inner <em>as the owner</em>. That makes this
 * class the single gate for shared access: controllers must call {@link #actingOwner} for
 * every trip-scoped request instead of using the JWT's uuid directly.
 *
 * <p>Answers are cached for a few seconds because photo grids fetch dozens of thumbnails at
 * once. Share changes made through this instance evict the trip immediately; other
 * instances pick them up within {@link #TTL}.
 */
@Component
public class TravelAccessService {

    static final Duration TTL = Duration.ofSeconds(10);

    public enum Section { BASIC, EXPENSE, MEMORIES, FILES }

    private final TravelInnerClient client;
    private final Cache<String, Optional<TripAccess>> cache = Caffeine.newBuilder()
            .expireAfterWrite(TTL)
            .maximumSize(10_000)
            .build();

    public TravelAccessService(TravelInnerClient client) {
        this.client = client;
    }

    /** The caller's access to a trip, or null when they have none (or the trip doesn't exist). */
    public TripAccess access(String tripId, String userUuid) {
        if (tripId == null || userUuid == null) return null;
        return cache.get(tripId + "|" + userUuid, k -> {
            try {
                return Optional.ofNullable(client.access(tripId, userUuid));
            } catch (IllegalArgumentException | SecurityException e) {
                return Optional.empty();
            }
        }).orElse(null);
    }

    /**
     * The uuid to call downstream services with, when {@code userUuid} may read (or, with
     * {@code write}, modify) {@code section} of the trip; null otherwise. Callers should answer
     * null with 404 so unshared trips are never confirmed to exist.
     */
    public String actingOwner(String tripId, String userUuid, Section section, boolean write) {
        TripAccess a = access(tripId, userUuid);
        return a != null && allows(a, section, write) ? a.ownerUuid() : null;
    }

    public static boolean allows(TripAccess a, Section section, boolean write) {
        if (a.isOwner()) return true;
        if (write && !a.canWrite()) return false;
        return switch (section) {
            case BASIC    -> true;
            case EXPENSE  -> a.expense();
            case MEMORIES -> a.memories();
            case FILES    -> a.files();
        };
    }

    /** Forget every cached answer for this trip — call after its shares change or it is deleted. */
    public void evict(String tripId) {
        String prefix = tripId + "|";
        cache.asMap().keySet().removeIf(k -> k.startsWith(prefix));
    }
}
