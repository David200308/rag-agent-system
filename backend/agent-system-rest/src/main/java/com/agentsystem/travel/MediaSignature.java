package com.agentsystem.travel;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;

/**
 * Magic-byte checks for travel memory uploads. Nothing here decodes an image — the server
 * never parses untrusted image data; previews are generated in the user's browser. This only
 * confirms each upload really is the format its extension claims.
 */
public final class MediaSignature {

    private MediaSignature() {}

    /** Accepted photo formats: wire name (sent to the browser) + canonical stored content type. */
    public enum PhotoFormat {
        JPEG("jpeg", "image/jpeg"),
        PNG("png", "image/png"),
        HEIF("heic", "image/heic"),
        RAW("raw", "image/x-raw");

        public final String wire;
        public final String contentType;

        PhotoFormat(String wire, String contentType) { this.wire = wire; this.contentType = contentType; }

        public static PhotoFormat fromContentType(String ct) {
            for (PhotoFormat f : values()) if (f.contentType.equals(ct)) return f;
            return RAW;
        }
    }

    private static final Set<String> HEIF_BRANDS =
            Set.of("heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1");

    /** Returns the format if the extension is allowed AND the bytes match it; otherwise null. */
    public static PhotoFormat detectPhoto(String filename, byte[] b) {
        String ext = extension(filename);
        return switch (ext) {
            case "jpg", "jpeg" -> isJpeg(b) ? PhotoFormat.JPEG : null;
            case "png"         -> startsWith(b, 0, new byte[]{(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'}) ? PhotoFormat.PNG : null;
            case "heic", "heif" -> HEIF_BRANDS.contains(ftypBrand(b)) ? PhotoFormat.HEIF : null;
            // TIFF-based raw formats
            case "dng", "cr2", "nef", "arw" -> isTiff(b) ? PhotoFormat.RAW : null;
            case "cr3" -> "crx ".equals(ftypBrand(b)) ? PhotoFormat.RAW : null;
            case "raf" -> startsWith(b, 0, ascii("FUJIFILMCCD-RAW")) ? PhotoFormat.RAW : null;
            case "orf" -> startsWith(b, 0, ascii("IIRO")) || startsWith(b, 0, ascii("IIRS"))
                          || startsWith(b, 0, ascii("MMOR")) ? PhotoFormat.RAW : null;
            case "rw2" -> startsWith(b, 0, new byte[]{'I', 'I', 'U', 0}) ? PhotoFormat.RAW : null;
            default -> null;
        };
    }

    /** Live Photo video component: a QuickTime / ISO-BMFF container with a .mov extension. */
    public static boolean isQuickTime(String filename, byte[] b) {
        if (!"mov".equals(extension(filename)) || b.length < 12) return false;
        String atom = new String(b, 4, 4, StandardCharsets.ISO_8859_1);
        return Set.of("ftyp", "moov", "mdat", "wide", "free", "skip", "pnot").contains(atom);
    }

    public static boolean isJpeg(byte[] b) {
        return startsWith(b, 0, new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF});
    }

    public static String extension(String filename) {
        if (filename == null) return "";
        int dot = filename.lastIndexOf('.');
        return dot < 0 ? "" : filename.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static boolean isTiff(byte[] b) {
        return startsWith(b, 0, new byte[]{'I', 'I', 0x2A, 0}) || startsWith(b, 0, new byte[]{'M', 'M', 0, 0x2A});
    }

    private static String ftypBrand(byte[] b) {
        if (b.length < 12 || !startsWith(b, 4, ascii("ftyp"))) return "";
        return new String(b, 8, 4, StandardCharsets.ISO_8859_1);
    }

    private static boolean startsWith(byte[] b, int offset, byte[] prefix) {
        if (b.length < offset + prefix.length) return false;
        for (int i = 0; i < prefix.length; i++) if (b[offset + i] != prefix[i]) return false;
        return true;
    }

    private static byte[] ascii(String s) { return s.getBytes(StandardCharsets.US_ASCII); }
}
