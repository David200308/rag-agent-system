package com.agentsystem.travel.service.impl;

/** Shared clean-up for user-entered strings stored by the travel services. */
final class InputSanitizer {

    private InputSanitizer() {}

    /** Basename only, no control/bidi-format chars, trimmed and truncated; null if nothing usable remains. */
    static String filename(String raw, int max) {
        if (raw == null) return null;
        String name = raw.replace('\\', '/');
        name = stripControl(name.substring(name.lastIndexOf('/') + 1)).trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) return null;
        return truncate(name, max);
    }

    /** Single-line label: control chars removed, whitespace collapsed; blank → null. */
    static String label(String raw, int max) {
        if (raw == null) return null;
        String c = stripControl(raw).trim().replaceAll("\\s+", " ");
        return c.isEmpty() ? null : truncate(c, max);
    }

    /** Multi-line text: keeps newlines/tabs, strips other control and bidi-format chars; blank → null. */
    static String text(String raw, int max) {
        if (raw == null) return null;
        StringBuilder sb = new StringBuilder();
        raw.codePoints()
                .filter(cp -> cp == '\n' || cp == '\t'
                        || (!Character.isISOControl(cp) && Character.getType(cp) != Character.FORMAT))
                .forEach(sb::appendCodePoint);
        String t = sb.toString().strip();
        return t.isEmpty() ? null : truncate(t, max);
    }

    static String stripControl(String s) {
        StringBuilder sb = new StringBuilder();
        s.codePoints()
                .filter(cp -> !Character.isISOControl(cp) && Character.getType(cp) != Character.FORMAT)
                .forEach(sb::appendCodePoint);
        return sb.toString();
    }

    private static String truncate(String s, int max) {
        if (s.length() <= max) return s;
        int end = max;
        if (Character.isHighSurrogate(s.charAt(end - 1))) end--;   // don't split a surrogate pair
        return s.substring(0, end);
    }
}
