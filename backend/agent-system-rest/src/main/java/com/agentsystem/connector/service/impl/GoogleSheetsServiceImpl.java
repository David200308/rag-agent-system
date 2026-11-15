package com.agentsystem.connector.service.impl;

import com.agentsystem.connector.service.GoogleSheetsService;

import com.agentsystem.connector.service.ConnectorTokenStore;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * Creates and writes to Google Sheets using the stored OAuth token.
 *
 * Flow:
 *  1. Load the unexpired token (Redis → MySQL).
 *  2. POST https://sheets.googleapis.com/v4/spreadsheets  → spreadsheetId.
 *  3. PUT  …/values/Sheet1!A1:append  → write rows.
 *  4. Return the spreadsheet URL.
 *
 * Content format accepted: plain text where rows are separated by newlines
 * and columns by tabs or commas.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GoogleSheetsServiceImpl implements GoogleSheetsService {

    private static final String SHEETS_BASE  = "https://sheets.googleapis.com/v4/spreadsheets";

    private final ConnectorTokenStore      tokenStore;
    private final RestClient.Builder       restClientBuilder;

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Create a new Google Sheet and populate it with the given data.
     *
     * @param title      spreadsheet title
     * @param content    plain text — rows separated by {@code \n}, columns by tab or comma
     * @param ownerUuid user whose token to use
     * @return the spreadsheet's browser URL
     */
    @Override
    public String createSpreadsheet(String title, String content, String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        String token = resolveAccessToken(uuid, orgId);

        // ── Step 1: create spreadsheet ───────────────────────────────────────
        CreateSheetResponse created = restClientBuilder.build()
                .post()
                .uri(SHEETS_BASE)
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer " + token)
                .body(Map.of(
                        "properties", Map.of("title", title),
                        "sheets", List.of(Map.of("properties", Map.of("title", "Sheet1")))
                ))
                .retrieve()
                .body(CreateSheetResponse.class);

        if (created == null || created.spreadsheetId() == null) {
            throw new IllegalStateException("Sheets API returned no spreadsheetId");
        }
        String sheetId = created.spreadsheetId();
        log.info("[GoogleSheetsService] Created sheet {} for {}", sheetId, uuid);

        // ── Step 2: write rows ────────────────────────────────────────────────
        if (content != null && !content.isBlank()) {
            List<List<Object>> rows = parseRows(content);
            Map<String, Object> body = Map.of(
                    "range",          "Sheet1!A1",
                    "majorDimension", "ROWS",
                    "values",         rows
            );
            restClientBuilder.build()
                    .put()
                    .uri(SHEETS_BASE + "/" + sheetId + "/values/Sheet1!A1?valueInputOption=RAW")
                    .contentType(MediaType.APPLICATION_JSON)
                    .header("Authorization", "Bearer " + token)
                    .body(body)
                    .retrieve()
                    .toBodilessEntity();
        }

        String url = "https://docs.google.com/spreadsheets/d/" + sheetId + "/edit";
        log.info("[GoogleSheetsService] Spreadsheet ready: {}", url);
        return url;
    }

    /**
     * Read the contents of an existing Google Sheet.
     *
     * @param sheetUrl   the browser URL or spreadsheet ID
     * @param ownerUuid user whose token to use
     * @return all cell values formatted as a tab-separated table
     */
    @Override
    public String readSpreadsheet(String sheetUrl, String ownerUuid, String orgId) {
        String uuid   = ownerUuid != null ? ownerUuid : "";
        String token   = resolveAccessToken(uuid, orgId);
        String sheetId = extractSheetId(sheetUrl);

        // Fetch sheet metadata to discover sheet names
        SpreadsheetMeta meta = restClientBuilder.build()
                .get()
                .uri(SHEETS_BASE + "/" + sheetId + "?fields=properties.title,sheets.properties")
                .header("Authorization", "Bearer " + token)
                .retrieve()
                .body(SpreadsheetMeta.class);

        if (meta == null) throw new IllegalStateException("Empty response from Sheets API");

        StringBuilder sb = new StringBuilder();
        if (meta.properties() != null && meta.properties().title() != null) {
            sb.append("# ").append(meta.properties().title()).append("\n\n");
        }

        List<String> sheetNames = (meta.sheets() != null)
                ? meta.sheets().stream()
                        .map(s -> s.properties() != null ? s.properties().title() : "Sheet1")
                        .toList()
                : List.of("Sheet1");

        for (String name : sheetNames) {
            ValueRange range = restClientBuilder.build()
                    .get()
                    .uri(SHEETS_BASE + "/" + sheetId + "/values/" + name)
                    .header("Authorization", "Bearer " + token)
                    .retrieve()
                    .body(ValueRange.class);

            if (range == null || range.values() == null || range.values().isEmpty()) continue;

            sb.append("## ").append(name).append("\n");
            for (List<Object> row : range.values()) {
                sb.append(String.join("\t", row.stream().map(Object::toString).toList())).append("\n");
            }
            sb.append("\n");
        }

        log.info("[GoogleSheetsService] Read sheet {} ({} chars)", sheetId, sb.length());
        return sb.toString();
    }

    private static String extractSheetId(String input) {
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("/spreadsheets/d/([a-zA-Z0-9_-]+)")
                .matcher(input);
        return m.find() ? m.group(1) : input.trim();
    }

    @Override
    public boolean isConnected(String ownerUuid, String orgId) {
        String uuid = ownerUuid != null ? ownerUuid : "";
        return tokenStore.findValid("google", uuid, orgId).isPresent();
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    /** Split text into a 2-D list: rows by newline, cells by tab then comma. */
    private List<List<Object>> parseRows(String content) {
        List<List<Object>> rows = new ArrayList<>();
        for (String line : content.split("\n")) {
            if (line.isBlank()) continue;
            String[] cells = line.contains("\t") ? line.split("\t") : line.split(",");
            rows.add(new ArrayList<>(Arrays.asList((Object[]) cells)));
        }
        return rows.isEmpty() ? List.of(List.of(content)) : rows;
    }

    // ── Token management (mirrors GoogleDocsService) ──────────────────────────

    /** Valid (unexpired) access token from Redis → MySQL; tokens are never refreshed. */
    private String resolveAccessToken(String uuid, String orgId) {
        return tokenStore.requireGoogleAccessToken(uuid, orgId);
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record CreateSheetResponse(@JsonProperty("spreadsheetId") String spreadsheetId) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record SpreadsheetMeta(
            @JsonProperty("properties") SheetProperties properties,
            @JsonProperty("sheets")     List<SheetEntry> sheets
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record SheetProperties(@JsonProperty("title") String title) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record SheetEntry(@JsonProperty("properties") SheetProperties properties) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    record ValueRange(@JsonProperty("values") List<List<Object>> values) {}
}
