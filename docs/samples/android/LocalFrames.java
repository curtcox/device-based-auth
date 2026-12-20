package org.devicebasedauth.sample;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Framing for a device nearby (spec/local-channels.md): a JSON text as QR codes or as Bluetooth LE
 * chunks. Draw each QR text with your QR library and pass what the camera reads to QrReader; write
 * each chunk to the GATT inbox with BluetoothGatt.writeCharacteristic, one after another, and pass
 * notifications from the outbox to BleReader. It only puts pieces together: check what they say.
 */
public final class LocalFrames {
    private static final int MAX_LENGTH = 40000;
    private static final Pattern FRAME = Pattern.compile("dba1:([A-Za-z0-9_-]{8}):([1-9]\\d?)/([1-9]\\d?):([\\x20-\\x7e]+)");

    private LocalFrames() {
    }

    /** JSON with every character outside ASCII written as a \\u escape, as both framings need. */
    static String ascii(String json) {
        StringBuilder out = new StringBuilder();
        for (char c : json.toCharArray()) out.append(c < 0x7f ? String.valueOf(c) : String.format("\\u%04x", (int) c));
        if (out.length() > MAX_LENGTH) throw new IllegalArgumentException("Too long to send to a device nearby");
        return out.toString();
    }

    private static String digest(String text) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(hash).substring(0, 8);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The texts of the QR codes, in order. 600 characters a code suits a phone screen. */
    public static List<String> qrFrames(String json, int size) {
        String text = ascii(json);
        int of = (text.length() + size - 1) / size;
        if (of > 99) throw new IllegalArgumentException("Too many codes; use a larger size");
        List<String> frames = new ArrayList<>();
        for (int i = 0; i < of; i++) frames.add("dba1:" + digest(text) + ":" + (i + 1) + "/" + of + ":" + text.substring(i * size, Math.min(text.length(), (i + 1) * size)));
        return frames;
    }

    /** Collects scanned codes in any order. */
    public static final class QrReader {
        private String id = "";
        private String[] parts = new String[0];

        /** The JSON text once every code was read; null until then, and for any other code. */
        public String add(String scanned) {
            Matcher m = FRAME.matcher(scanned);
            if (!m.matches()) return null;
            int n = Integer.parseInt(m.group(2));
            int of = Integer.parseInt(m.group(3));
            if (n > of) return null;
            if (!id.equals(m.group(1)) || parts.length != of) {
                id = m.group(1);
                parts = new String[of];
            }
            parts[n - 1] = m.group(4);
            if (Arrays.asList(parts).contains(null)) return null;
            String text = String.join("", parts);
            String expected = id;
            id = "";
            if (!digest(text).equals(expected)) throw new IllegalArgumentException("The codes do not fit together; scan them again");
            return text;
        }
    }

    static int crc16(byte[] bytes, int length) {
        int crc = 0xffff;
        for (int i = 0; i < length; i++) {
            crc ^= (bytes[i] & 0xff) << 8;
            for (int k = 0; k < 8; k++) crc = ((crc & 0x8000) != 0 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
        }
        return crc;
    }

    /** The chunks to write, for the MTU from onMtuChanged (23 until then). */
    public static List<byte[]> bleChunks(String json, int mtu, int seq) {
        byte[] text = ascii(json).getBytes(StandardCharsets.US_ASCII);
        int crc = crc16(text, text.length);
        byte[] all = Arrays.copyOf(text, text.length + 2);
        all[text.length] = (byte) (crc >> 8);
        all[text.length + 1] = (byte) crc;
        int size = mtu - 9;
        int count = (all.length + size - 1) / size;
        List<byte[]> chunks = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            ByteArrayOutputStream chunk = new ByteArrayOutputStream();
            for (int field : new int[] {seq, i, count}) {
                chunk.write(field >> 8);
                chunk.write(field);
            }
            chunk.write(all, i * size, Math.min(size, all.length - i * size));
            chunks.add(chunk.toByteArray());
        }
        return chunks;
    }

    /** Collects chunks of one connection. */
    public static final class BleReader {
        private int seq = -1;
        private byte[][] parts = new byte[0][];

        private static int u16(byte[] b, int at) {
            return (b[at] & 0xff) << 8 | (b[at + 1] & 0xff);
        }

        /** The JSON text once every chunk arrived, else null. */
        public String add(byte[] chunk) {
            if (chunk.length < 7 || u16(chunk, 2) >= u16(chunk, 4)) throw new IllegalArgumentException("Not a chunk");
            if (seq != u16(chunk, 0) || parts.length != u16(chunk, 4)) {
                seq = u16(chunk, 0);
                parts = new byte[u16(chunk, 4)][];
            }
            parts[u16(chunk, 2)] = Arrays.copyOfRange(chunk, 6, chunk.length);
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            boolean whole = true;
            for (byte[] part : parts) {
                if (part == null) whole = false;
                else all.write(part, 0, part.length);
            }
            if (all.size() > MAX_LENGTH + 2) {
                seq = -1;
                throw new IllegalArgumentException("The message is too long");
            }
            if (!whole) return null;
            seq = -1;
            byte[] bytes = all.toByteArray();
            if (bytes.length < 2 || crc16(bytes, bytes.length - 2) != u16(bytes, bytes.length - 2)) throw new IllegalArgumentException("A message arrived damaged");
            return new String(bytes, 0, bytes.length - 2, StandardCharsets.US_ASCII);
        }
    }
}
