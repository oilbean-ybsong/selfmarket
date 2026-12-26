package io.github.oilbeanybsong.selfmarket;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.zip.DataFormatException;
import java.util.zip.Inflater;

/**
 * 인터넷에 있는 apk의 패키지 이름과 버전을 읽습니다.
 * 전체를 받지 않고 zip 목차와 AndroidManifest.xml 부분만 받습니다.
 */
final class ApkInfo {
    private static final int TAIL = 65557; // zip 끝 기록이 놓일 수 있는 가장 넓은 범위
    private static final int LIMIT = 16 << 20;
    private static final String MANIFEST = "AndroidManifest.xml";

    final String pkg, name;
    final long code;

    private ApkInfo(String pkg, long code, String name) {
        this.pkg = pkg;
        this.code = code;
        this.name = name;
    }

    static ApkInfo read(String url, long size) throws IOException {
        try {
            long tailStart = Math.max(0, size - TAIL);
            ByteBuffer tail = range(url, tailStart, size - tailStart);
            int end = tail.limit() - 22;
            while (end >= 0 && tail.getInt(end) != 0x06054b50) end--;
            if (end < 0) throw new IOException("zip 형식이 아닙니다");
            long dirSize = u32(tail, end + 12), dirStart = u32(tail, end + 16);
            ByteBuffer dir = dirStart >= tailStart ? slice(tail, (int) (dirStart - tailStart), (int) dirSize) : range(url, dirStart, dirSize);

            for (int p = 0; p + 46 <= dir.limit() && dir.getInt(p) == 0x02014b50; ) {
                int nameLen = u16(dir, p + 28);
                if (MANIFEST.equals(text(dir, p + 46, nameLen, false))) {
                    int method = u16(dir, p + 10);
                    long packed = u32(dir, p + 20), at = u32(dir, p + 42);
                    int extra = u16(range(url, at, 30), 28);
                    ByteBuffer data = range(url, at + 30 + nameLen + extra, packed);
                    return parse(method == 0 ? data : inflate(data, (int) Math.min(LIMIT, u32(dir, p + 24))));
                }
                p += 46 + nameLen + u16(dir, p + 30) + u16(dir, p + 32);
            }
            throw new IOException("AndroidManifest.xml이 없습니다");
        } catch (IndexOutOfBoundsException | IllegalArgumentException | DataFormatException e) {
            throw new IOException(e);
        }
    }

    private static ByteBuffer range(String url, long from, long length) throws IOException {
        if (length <= 0 || length > LIMIT) throw new IOException("크기가 올바르지 않습니다");
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(20000);
        con.setReadTimeout(30000);
        con.setRequestProperty("Range", "bytes=" + from + "-" + (from + length - 1));
        con.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (con.getResponseCode() != 206) throw new IOException("HTTP " + con.getResponseCode());
            ByteArrayOutputStream out = new ByteArrayOutputStream((int) length);
            try (InputStream in = con.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; out.size() < length && (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            if (out.size() != length) throw new IOException("incomplete");
            return little(out.toByteArray());
        } finally {
            con.disconnect();
        }
    }

    private static ByteBuffer inflate(ByteBuffer in, int size) throws DataFormatException, IOException {
        Inflater z = new Inflater(true);
        try {
            z.setInput(in.array(), in.arrayOffset(), in.limit());
            byte[] out = new byte[size];
            int done = 0;
            for (int n; done < size && (n = z.inflate(out, done, size - done)) > 0; ) done += n;
            if (done != size) throw new IOException("incomplete");
            return little(out);
        } finally {
            z.end();
        }
    }

    /** 안드로이드 이진 XML의 첫 태그(manifest)에서 필요한 속성만 읽습니다. */
    static ApkInfo parse(ByteBuffer b) throws IOException {
        int pool = -1, ids = -1, idCount = 0;
        for (int p = u16(b, 2); p + 8 <= b.limit(); ) {
            int type = u16(b, p), size = b.getInt(p + 4);
            if (size < 8) break;
            if (type == 0x0001) {
                pool = p;
            } else if (type == 0x0180) {
                ids = p + 8;
                idCount = (size - 8) / 4;
            } else if (type == 0x0102) {
                String pkg = "", name = "";
                long code = 0, major = 0;
                int attrs = p + 16 + u16(b, p + 24), step = u16(b, p + 26), count = u16(b, p + 28);
                for (int a = attrs; count-- > 0; a += step) {
                    int key = b.getInt(a + 4), kind = b.get(a + 15), value = b.getInt(a + 16);
                    int id = key >= 0 && key < idCount ? b.getInt(ids + key * 4) : 0;
                    if (id == 0x0101021b) code = value & 0xffffffffL;
                    else if (id == 0x01010576) major = value & 0xffffffffL;
                    else if (id == 0x0101021c) name = kind == 3 ? string(b, pool, value) : "";
                    else if (id == 0 && kind == 3 && "package".equals(string(b, pool, key))) pkg = string(b, pool, value);
                }
                if (pkg.isEmpty()) break;
                return new ApkInfo(pkg, major << 32 | code, name);
            }
            p += size;
        }
        throw new IOException("앱 정보를 읽을 수 없습니다");
    }

    private static String string(ByteBuffer b, int pool, int index) {
        boolean utf8 = (b.getInt(pool + 16) & 0x100) != 0;
        int p = pool + b.getInt(pool + 20) + b.getInt(pool + u16(b, pool + 2) + index * 4);
        if (utf8) {
            p += (b.get(p) & 0x80) != 0 ? 2 : 1; // 글자 수는 건너뛰고 바이트 수를 읽습니다.
            int n = b.get(p++) & 0xff;
            if ((n & 0x80) != 0) n = (n & 0x7f) << 8 | (b.get(p++) & 0xff);
            return text(b, p, n, false);
        }
        int n = u16(b, p);
        p += 2;
        if ((n & 0x8000) != 0) {
            n = (n & 0x7fff) << 16 | u16(b, p);
            p += 2;
        }
        return text(b, p, n * 2, true);
    }

    private static String text(ByteBuffer b, int at, int bytes, boolean utf16) {
        return new String(b.array(), b.arrayOffset() + at, bytes, utf16 ? StandardCharsets.UTF_16LE : StandardCharsets.UTF_8);
    }

    private static ByteBuffer little(byte[] a) {
        return ByteBuffer.wrap(a).order(ByteOrder.LITTLE_ENDIAN);
    }

    private static ByteBuffer slice(ByteBuffer b, int from, int length) {
        byte[] out = new byte[length];
        System.arraycopy(b.array(), from, out, 0, length);
        return little(out);
    }

    private static int u16(ByteBuffer b, int at) {
        return b.getShort(at) & 0xffff;
    }

    private static long u32(ByteBuffer b, int at) {
        return b.getInt(at) & 0xffffffffL;
    }
}
