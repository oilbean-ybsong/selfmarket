package io.github.oilbeanybsong.selfmarket;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** apk를 내려받아 확인한 뒤 설치하고, 어떤 앱의 어떤 버전을 설치했는지 기억합니다. */
final class Installer {
    /** 화면에 진행 상황을 알립니다. progress는 0~100이고, 모르면 -1입니다. */
    interface Listener {
        void onState(String url, String state, int progress, String message);
        /** apk의 패키지 이름과 버전을 알립니다. 읽지 못했으면 info는 null입니다. */
        void onInfo(String url, JSONObject info);
        /** 설치 확인 창을 띄웁니다. */
        void onConfirm(Intent intent);
        /** 앙스마켓 자신의 새 버전(ApkProvider.file)을 안드로이드 설치 화면으로 엽니다. */
        void onSelfUpdate(String url);
    }

    static final String FILES = BuildConfig.FILES;
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private static final ExecutorService READ = Executors.newFixedThreadPool(3);
    static volatile Listener listener;

    private Installer() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("installed", Context.MODE_PRIVATE);
    }

    private static void state(String url, String state, int progress, String message) {
        Listener l = listener;
        if (l != null) l.onState(url, state, progress, message);
    }

    static long versionCode(PackageInfo p) {
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    private static PackageInfo find(Context c, String pkg) {
        try {
            return c.getPackageManager().getPackageInfo(pkg, 0);
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }

    /** 앱 이름별로 지금 설치된 버전의 태그를 돌려줍니다. 기억한 버전과 실제 버전이 다르면 태그는 빈 값입니다. */
    static JSONObject installed(Context c) throws JSONException {
        JSONObject out = new JSONObject();
        for (Map.Entry<String, ?> e : prefs(c).getAll().entrySet()) {
            JSONObject saved = new JSONObject((String) e.getValue());
            PackageInfo p = find(c, saved.getString("pkg"));
            if (p == null) continue;
            boolean same = versionCode(p) == saved.getLong("code");
            out.put(e.getKey(), new JSONObject().put("pkg", p.packageName).put("tag", same ? saved.getString("tag") : ""));
        }
        PackageInfo self = find(c, c.getPackageName());
        String name = c.getString(R.string.app_name);
        if (self != null) out.put(name, new JSONObject().put("pkg", self.packageName).put("tag", name + "-v" + self.versionName));
        return out;
    }

    /** 휴대폰에 설치된 버전입니다. 어디서 설치했는지는 상관없습니다. 없으면 빈 값입니다. */
    static JSONObject version(Context c, String pkg) throws JSONException {
        PackageInfo p = find(c, pkg);
        JSONObject out = new JSONObject();
        return p == null ? out : out.put("code", versionCode(p)).put("name", p.versionName == null ? "" : p.versionName);
    }

    /** 인터넷에 있는 apk의 정보를 읽습니다. 파일 내용(sha256)이 같으면 기억해 둔 값을 씁니다. */
    static JSONObject info(Context c, String url, long size, String sha256) throws IOException, JSONException {
        SharedPreferences cache = c.getApplicationContext().getSharedPreferences("apks", Context.MODE_PRIVATE);
        String saved = sha256.isEmpty() ? null : cache.getString(sha256, null);
        if (saved != null) return new JSONObject(saved);
        ApkInfo a = ApkInfo.read(url, size);
        JSONObject info = new JSONObject().put("pkg", a.pkg).put("code", a.code).put("name", a.name);
        if (!sha256.isEmpty()) cache.edit().putString(sha256, info.toString()).apply();
        return info;
    }

    /** info를 따로 읽어 화면에 알립니다. */
    static void inspect(Context c, String url, long size, String sha256) {
        READ.execute(() -> {
            JSONObject info = null;
            try {
                info = info(c, url, size, sha256);
            } catch (IOException | JSONException ignored) {
            }
            Listener l = listener;
            if (l != null) l.onInfo(url, info);
        });
    }

    static void install(Context context, String title, String tag, String url, String sha256) {
        Context c = context.getApplicationContext();
        WORK.execute(() -> {
            File apk = new File(c.getCacheDir(), "download.apk");
            try {
                download(url, apk, sha256);
                state(url, "installing", -1, "");
                PackageInfo info = c.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null) throw new UserError("설치할 수 없는 apk 파일이에요.");
                if (info.packageName.equals(c.getPackageName())) {
                    // 자신을 직접 바꾸면 안드로이드가 앙스마켓을 말없이 끕니다.
                    // 안드로이드 설치 화면에 맡기면 진행 상황과 '열기' 버튼이 나옵니다.
                    File self = ApkProvider.file(c);
                    if (!apk.renameTo(self)) throw new UserError("저장 공간이 부족해요.");
                    Listener l = listener;
                    if (l != null) l.onSelfUpdate(url);
                    return;
                }
                commit(c, info, title, tag, url, apk);
            } catch (Exception e) {
                String m = e instanceof UserError ? e.getMessage() : "내려받지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.";
                state(url, "error", -1, m);
            } finally {
                apk.delete();
            }
        });
    }

    private static final class UserError extends Exception {
        UserError(String message) { super(message); }
    }

    private static void download(String url, File to, String sha256) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(20000);
        con.setReadTimeout(30000);
        try {
            if (con.getResponseCode() != 200) throw new IOException("HTTP " + con.getResponseCode());
            long total = con.getContentLengthLong(), done = 0;
            int last = -1;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = con.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) {
                    out.write(buf, 0, n);
                    digest.update(buf, 0, n);
                    done += n;
                    int percent = total > 0 ? (int) (done * 100 / total) : -1;
                    if (percent != last) state(url, "downloading", last = percent, "");
                }
            }
            if (total > 0 && done != total) throw new IOException("incomplete");
            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest()) hex.append(String.format("%02x", b));
            if (!sha256.isEmpty() && !hex.toString().equalsIgnoreCase(sha256)) throw new UserError("받은 파일이 원본과 달라 설치를 멈췄어요. 다시 시도해 주세요.");
        } finally {
            con.disconnect();
        }
    }

    private static void commit(Context c, PackageInfo info, String title, String tag, String url, File apk) throws Exception {
        PackageInstaller installer = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(info.packageName);
        params.setSize(apk.length());
        // 조건이 맞는 업데이트는 확인 없이 설치하고, 아니면 안드로이드가 확인 창을 요청합니다.
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);

        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("app.apk", 0, apk.length())) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
                session.fsync(out);
            }
            JSONObject record = new JSONObject().put("pkg", info.packageName).put("tag", tag).put("code", versionCode(info));
            Intent result = new Intent(c, InstallReceiver.class)
                    .putExtra("title", title).putExtra("url", url).putExtra("record", record.toString());
            // 설치 프로그램이 결과를 채워 넣어야 하므로 변경 가능한 PendingIntent가 필요합니다.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(c, id, result, flags).getIntentSender());
        } catch (Exception e) {
            installer.abandonSession(id);
            throw e;
        }
    }

    @SuppressWarnings("deprecation")
    static void onResult(Context c, Intent i) {
        String url = i.getStringExtra("url");
        int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        switch (status) {
            case PackageInstaller.STATUS_PENDING_USER_ACTION:
                Listener l = listener;
                Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (l != null && confirm != null) l.onConfirm(confirm);
                break;
            case PackageInstaller.STATUS_SUCCESS:
                prefs(c).edit().putString(i.getStringExtra("title"), i.getStringExtra("record")).apply();
                state(url, "done", 100, "");
                break;
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                state(url, "cancelled", -1, "설치가 취소됐어요.");
                break;
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                state(url, "error", -1, "이미 설치된 앱과 서명이 달라요. 기존 앱을 지운 뒤 다시 설치해 주세요.");
                break;
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                state(url, "error", -1, "저장 공간이 부족해요.");
                break;
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                state(url, "error", -1, "이 기기에서는 설치할 수 없는 앱이에요.");
                break;
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                state(url, "error", -1, "기기의 보안 설정이 설치를 막았어요.");
                break;
            default:
                String m = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                boolean older = m != null && m.contains("DOWNGRADE");
                state(url, "error", -1, older ? "더 새로운 버전이 이미 설치되어 있어요." : "설치하지 못했어요. 다시 시도해 주세요.");
        }
    }
}
