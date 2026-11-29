package com.agentsystem.travel;

import com.agentsystem.travel.MediaSignature.PhotoFormat;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;

class MediaSignatureTest {

    private static byte[] ftyp(String brand) {
        byte[] b = new byte[16];
        System.arraycopy("ftyp".getBytes(StandardCharsets.US_ASCII), 0, b, 4, 4);
        System.arraycopy(brand.getBytes(StandardCharsets.US_ASCII), 0, b, 8, 4);
        return b;
    }

    @Test
    void acceptsRealSignatures() {
        assertThat(MediaSignature.detectPhoto("a.JPG", new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 0})).isEqualTo(PhotoFormat.JPEG);
        assertThat(MediaSignature.detectPhoto("a.png", new byte[]{(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'})).isEqualTo(PhotoFormat.PNG);
        assertThat(MediaSignature.detectPhoto("IMG_1.HEIC", ftyp("heic"))).isEqualTo(PhotoFormat.HEIF);
        assertThat(MediaSignature.detectPhoto("a.heif", ftyp("mif1"))).isEqualTo(PhotoFormat.HEIF);
        assertThat(MediaSignature.detectPhoto("a.dng", new byte[]{'I', 'I', 0x2A, 0})).isEqualTo(PhotoFormat.RAW);
        assertThat(MediaSignature.detectPhoto("a.nef", new byte[]{'M', 'M', 0, 0x2A})).isEqualTo(PhotoFormat.RAW);
        assertThat(MediaSignature.detectPhoto("a.cr3", ftyp("crx "))).isEqualTo(PhotoFormat.RAW);
    }

    @Test
    void rejectsMismatchedOrDisallowed() {
        byte[] html = "<html><script>".getBytes(StandardCharsets.UTF_8);
        assertThat(MediaSignature.detectPhoto("x.jpg", html)).isNull();
        assertThat(MediaSignature.detectPhoto("x.heic", ftyp("isom"))).isNull();   // mp4, not HEIF
        assertThat(MediaSignature.detectPhoto("x.svg", html)).isNull();
        assertThat(MediaSignature.detectPhoto("x.gif", "GIF89a".getBytes())).isNull();
        assertThat(MediaSignature.detectPhoto("noext", new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF})).isNull();
    }

    @Test
    void quickTimeNeedsMovExtensionAndAtom() {
        assertThat(MediaSignature.isQuickTime("IMG_1.MOV", ftyp("qt  "))).isTrue();
        assertThat(MediaSignature.isQuickTime("IMG_1.mp4", ftyp("qt  "))).isFalse();
        assertThat(MediaSignature.isQuickTime("IMG_1.mov", "<html>......".getBytes())).isFalse();
    }
}
