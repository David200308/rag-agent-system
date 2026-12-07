package com.agentsystem.travel;

import com.agentsystem.travel.TravelAccessService.Section;
import com.agentsystem.travel.TravelInnerClient.TripAccess;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelAccessServiceTest {

    @Mock TravelInnerClient client;
    @InjectMocks TravelAccessService service;

    private static TripAccess grantee(String role, boolean expense, boolean memories, boolean files) {
        return new TripAccess("t1", "owner", role, expense, memories, files);
    }

    @Test
    void owner_canDoEverything() {
        TripAccess a = new TripAccess("t1", "owner", "OWNER", true, true, true);
        for (Section s : Section.values()) {
            assertThat(TravelAccessService.allows(a, s, true)).isTrue();
        }
    }

    @Test
    void readGrantee_seesBasicAndSharedSections_butCannotWrite() {
        TripAccess a = grantee("READ", false, false, true);
        assertThat(TravelAccessService.allows(a, Section.BASIC, false)).isTrue();
        assertThat(TravelAccessService.allows(a, Section.FILES, false)).isTrue();
        assertThat(TravelAccessService.allows(a, Section.MEMORIES, false)).isFalse();
        assertThat(TravelAccessService.allows(a, Section.EXPENSE, false)).isFalse();
        assertThat(TravelAccessService.allows(a, Section.BASIC, true)).isFalse();
        assertThat(TravelAccessService.allows(a, Section.FILES, true)).isFalse();
    }

    @Test
    void writeGrantee_canWriteOnlySharedSections() {
        TripAccess a = grantee("WRITE", true, false, false);
        assertThat(TravelAccessService.allows(a, Section.BASIC, true)).isTrue();
        assertThat(TravelAccessService.allows(a, Section.EXPENSE, true)).isTrue();
        assertThat(TravelAccessService.allows(a, Section.MEMORIES, true)).isFalse();
        assertThat(TravelAccessService.allows(a, Section.FILES, false)).isFalse();
    }

    @Test
    void actingOwner_returnsTripOwner_forPermittedGrantee() {
        when(client.access("t1", "friend")).thenReturn(grantee("READ", false, true, false));
        assertThat(service.actingOwner("t1", "friend", Section.MEMORIES, false)).isEqualTo("owner");
    }

    @Test
    void actingOwner_null_whenNoAccess() {
        when(client.access("t1", "stranger")).thenThrow(new IllegalArgumentException("Not found"));
        assertThat(service.actingOwner("t1", "stranger", Section.BASIC, false)).isNull();
    }

    @Test
    void answersAreCached_untilEvicted() {
        when(client.access("t1", "friend")).thenReturn(grantee("READ", false, false, true));
        service.actingOwner("t1", "friend", Section.FILES, false);
        service.actingOwner("t1", "friend", Section.FILES, false);
        verify(client, times(1)).access("t1", "friend");

        service.evict("t1");
        service.actingOwner("t1", "friend", Section.FILES, false);
        verify(client, times(2)).access("t1", "friend");
    }
}
