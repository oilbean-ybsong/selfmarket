package io.github.oilbeanybsong.selfmarket;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** 몇 시간마다 새 버전을 확인해, 설치된 앱에 업데이트가 있으면 알립니다. */
public class UpdateJob extends JobService {
    private static final int JOB = 1, NOTE = 1;
    private static final String CHANNEL = "updates";

    private Thread work;

    /** 이미 예약되어 있으면 그대로 둡니다. 다시 예약하면 기다린 시간이 처음부터 시작되기 때문입니다. */
    static void schedule(Context c) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(JOB) != null) return;
        jobs.schedule(new JobInfo.Builder(JOB, new ComponentName(c, UpdateJob.class))
                .setPeriodic(TimeUnit.HOURS.toMillis(3))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build());
    }

    /** 앙스마켓을 업데이트한 뒤 한 번도 열지 않아도 확인을 이어갑니다. */
    public static class Restart extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) schedule(context);
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        work = new Thread(() -> {
            boolean retry = false;
            try {
                Map<String, String> updates = new LinkedHashMap<>();
                boolean complete = findUpdates(this, updates);
                notifyUpdates(this, updates, complete);
                retry = !complete;
            } catch (IOException e) {
                retry = true;
            } catch (JSONException ignored) {
            }
            jobFinished(params, retry);
        });
        work.start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        if (work != null) work.interrupt();
        return true;
    }

    /** 업데이트할 수 있는 앱을 "앱 이름 → 새 버전 파일 주소"로 out에 담습니다. 모든 앱을 확인했으면 true입니다. */
    private static boolean findUpdates(Context c, Map<String, String> out) throws IOException, JSONException {
        // 다운로드 화면과 같이, 제목이 같은 릴리스 가운데 가장 최근 것을 그 앱의 최신 버전으로 봅니다.
        Map<String, JSONObject> latest = new LinkedHashMap<>();
        for (JSONObject r : releases()) {
            if (r.optBoolean("draft") || r.getJSONArray("assets").length() == 0) continue;
            String title = r.isNull("name") ? "" : r.getString("name").trim();
            if (title.isEmpty()) title = r.getString("tag_name").trim();
            JSONObject old = latest.get(title);
            if (old == null || r.optString("published_at").compareTo(old.optString("published_at")) > 0) latest.put(title, r);
        }
        boolean complete = true;
        for (Map.Entry<String, JSONObject> e : latest.entrySet()) {
            JSONObject apk = apk(e.getValue().getJSONArray("assets"));
            if (apk == null) continue;
            String url = apk.getString("browser_download_url");
            String digest = apk.isNull("digest") ? "" : apk.getString("digest").replaceFirst("^sha256:", "");
            try {
                JSONObject fresh = Installer.info(c, url, apk.getLong("size"), digest);
                JSONObject now = Installer.version(c, fresh.getString("pkg"));
                if (now.length() > 0 && isNewer(fresh, now)) out.put(e.getKey(), url);
            } catch (IOException unreadable) {
                complete = false; // 한 앱의 정보를 못 읽어도 나머지 앱은 확인합니다.
            }
        }
        return complete;
    }

    /** 다운로드 화면의 '업데이트' 버튼과 같은 기준입니다. */
    static boolean isNewer(JSONObject fresh, JSONObject now) throws JSONException {
        long a = fresh.getLong("code"), b = now.getLong("code");
        if (a != b) return a > b;
        String x = fresh.optString("name"), y = now.optString("name");
        return !x.isEmpty() && !y.isEmpty() && !x.equals(y);
    }

    private static JSONObject apk(JSONArray assets) throws JSONException {
        for (int i = 0; i < assets.length(); i++) {
            if (assets.getJSONObject(i).getString("name").toLowerCase().endsWith(".apk")) return assets.getJSONObject(i);
        }
        return null;
    }

    private static List<JSONObject> releases() throws IOException, JSONException {
        List<JSONObject> all = new ArrayList<>();
        for (int page = 1; ; page++) {
            JSONArray part = new JSONArray(get(BuildConfig.API + "?per_page=100&page=" + page));
            for (int i = 0; i < part.length(); i++) all.add(part.getJSONObject(i));
            if (part.length() < 100) return all;
        }
    }

    private static String get(String url) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(20000);
        con.setReadTimeout(30000);
        con.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            if (con.getResponseCode() != 200) throw new IOException("HTTP " + con.getResponseCode());
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = con.getInputStream()) {
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            return out.toString("UTF-8");
        } finally {
            con.disconnect();
        }
    }

    private static void notifyUpdates(Context c, Map<String, String> updates, boolean complete) {
        NotificationManager notes = c.getSystemService(NotificationManager.class);
        SharedPreferences prefs = c.getSharedPreferences("updates", MODE_PRIVATE);
        Set<String> told = prefs.getStringSet("told", Collections.emptySet());
        Set<String> urls = new HashSet<>(updates.values());
        if (updates.isEmpty()) {
            if (complete) notes.cancel(NOTE);
        } else if (!told.containsAll(urls)) {
            // 같은 버전은 한 번만 알립니다. 꺼 둔 알림은 나중에 켰을 때 알 수 있게 기록하지 않습니다.
            if (!notes.areNotificationsEnabled()) return;
            notes.createNotificationChannel(new NotificationChannel(CHANNEL, "앱 업데이트", NotificationManager.IMPORTANCE_DEFAULT));
            String names = String.join(", ", updates.keySet());
            String title = updates.size() == 1 ? names + " 업데이트가 있어요" : "앱 " + updates.size() + "개의 업데이트가 있어요";
            String text = updates.size() == 1 ? "눌러서 새 버전을 설치하세요." : names;
            PendingIntent open = PendingIntent.getActivity(c, 0,
                    new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE);
            notes.notify(NOTE, new Notification.Builder(c, CHANNEL)
                    .setSmallIcon(R.drawable.ic_notify)
                    .setColor(0xFF0B57D0)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new Notification.BigTextStyle().bigText(text))
                    .setContentIntent(open)
                    .setAutoCancel(true)
                    .build());
        }
        urls.addAll(told);
        prefs.edit().putStringSet("told", urls).apply();
    }
}
