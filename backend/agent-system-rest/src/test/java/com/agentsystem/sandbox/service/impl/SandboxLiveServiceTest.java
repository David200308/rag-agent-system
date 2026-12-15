package com.agentsystem.sandbox.service.impl;

import com.agentsystem.sandbox.service.SandboxService;
import com.agentsystem.sandbox.service.impl.SandboxLiveServiceImpl.LiveEvent;
import com.agentsystem.sandbox.service.impl.SandboxLiveServiceImpl.Type;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.redisson.api.RTopic;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.Codec;
import org.springframework.data.redis.core.ListOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SandboxLiveServiceTest {

    SandboxService         sandbox = mock(SandboxService.class);
    RTopic                 topic   = mock(RTopic.class);
    List<String>           history = new CopyOnWriteArrayList<>();
    SandboxLiveServiceImpl live;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        RedissonClient redisson = mock(RedissonClient.class);
        when(redisson.getTopic(anyString(), any(Codec.class))).thenReturn(topic);
        ListOperations<String, String> lists = mock(ListOperations.class);
        when(lists.rightPush(anyString(), anyString())).thenAnswer(inv -> {
            history.add(inv.getArgument(1));
            return (long) history.size();
        });
        when(lists.range(anyString(), anyLong(), anyLong())).thenAnswer(inv -> List.copyOf(history));
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.opsForList()).thenReturn(lists);

        live = new SandboxLiveServiceImpl(sandbox, redisson, redis, new ObjectMapper());
        ReflectionTestUtils.setField(live, "execTimeoutSeconds", 30);
        live.init();
    }

    @Test
    void exec_streamsOutputBeforeTheCommandEnds() {
        when(sandbox.exec(eq("cid"), eq("make"), any())).thenAnswer(inv -> {
            SandboxService.ExecListener l = inv.getArgument(2);
            l.onOutput("step 1\n");
            Thread.sleep(600);
            assertThat(live.history("sb")).extracting(LiveEvent::type).containsExactly(Type.START, Type.OUTPUT);
            l.onOutput("step 2\n");
            l.onExit(2);
            return "step 1\nstep 2\n";
        });

        assertThat(live.exec("sb", "cid", "Chat", "make")).isEqualTo("step 1\nstep 2\n");

        List<LiveEvent> events = live.history("sb");
        assertThat(events).extracting(LiveEvent::type)
                .containsExactly(Type.START, Type.OUTPUT, Type.OUTPUT, Type.END);
        assertThat(events).extracting(LiveEvent::execId).containsOnly(events.get(0).execId());
        assertThat(events.get(0)).returns("make", LiveEvent::command).returns("Chat", LiveEvent::source);
        assertThat(events.get(3)).returns(2, LiveEvent::exitCode).returns(null, LiveEvent::error);
    }

    @Test
    void exec_capsBroadcastOutputButReturnsAllOfIt() {
        String big = "x".repeat(200_000);
        when(sandbox.exec(any(), any(), any())).thenAnswer(inv -> {
            SandboxService.ExecListener l = inv.getArgument(2);
            l.onOutput(big);
            l.onOutput("more");
            l.onExit(0);
            return big;
        });

        assertThat(live.exec("sb", "cid", "Chat", "cat big")).isEqualTo(big);

        assertThat(live.history("sb")).filteredOn(e -> e.type() == Type.OUTPUT).singleElement()
                .satisfies(e -> assertThat(e.data()).hasSizeLessThan(66_000)
                        .endsWith("[output truncated in live view]\n"));
    }

    @Test
    void exec_timeoutIsReportedAsError() {
        when(sandbox.exec(any(), any(), any())).thenReturn("[Error executing command: timed out]");

        live.exec("sb", "cid", "Chat", "sleep 99");

        assertThat(live.history("sb").getLast())
                .returns(Type.END, LiveEvent::type)
                .returns(null, LiveEvent::exitCode)
                .returns("[Error executing command: timed out]", LiveEvent::error);
    }

    @Test
    void exec_killedSandboxEndsTheCommandAndRethrows() {
        when(sandbox.exec(any(), any(), any())).thenThrow(new SandboxService.SandboxKilledException("cpu"));

        assertThatThrownBy(() -> live.exec("sb", "cid", "Chat", "x"))
                .isInstanceOf(SandboxService.SandboxKilledException.class);
        assertThat(live.history("sb").getLast()).returns("cpu", LiveEvent::error);
    }

    @Test
    void exec_stillRunsWhenBroadcastingFails() {
        when(topic.publish(any())).thenThrow(new RuntimeException("redis down"));
        when(sandbox.exec(any(), any(), any())).thenReturn("ok");

        assertThat(live.exec("sb", "cid", "Chat", "x")).isEqualTo("ok");
    }

    @Test
    void history_closesCommandsWhoseBackendDied() throws Exception {
        history.add(new ObjectMapper().writeValueAsString(new LiveEvent("1", "sb", "e1", Type.START,
                System.currentTimeMillis() - 120_000, "Chat", "sleep", null, null, null)));

        assertThat(live.history("sb")).hasSize(2).last()
                .returns(Type.END, LiveEvent::type).returns("Interrupted", LiveEvent::error);
    }
}
