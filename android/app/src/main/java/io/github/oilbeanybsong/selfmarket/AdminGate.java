package io.github.oilbeanybsong.selfmarket;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * 이 휴대폰의 번호가 관리자 번호인지 확인합니다.
 *
 * 저장소와 apk가 공개라서 번호는 적지 않고, 번호를 되찾을 수 없도록 해시의 앞 14비트만 비교합니다.
 * 다른 번호가 우연히 맞을 확률은 약 1/16,000이며, 맞더라도 액세스 키 없이는 아무것도 바꿀 수 없습니다.
 */
final class AdminGate {
    static final String[] PERMISSIONS = {Manifest.permission.READ_PHONE_NUMBERS, Manifest.permission.READ_PHONE_STATE};

    private AdminGate() {}

    static boolean allowed(Context c) {
        for (String p : PERMISSIONS) if (c.checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    /** 유심이 두 개면 두 번호를 모두 돌려줍니다. 통신사가 번호를 알려주지 않으면 비어 있습니다. */
    @SuppressLint({"MissingPermission", "HardwareIds"})
    @SuppressWarnings("deprecation")
    static Set<String> numbers(Context c) {
        Set<String> out = new LinkedHashSet<>();
        TelephonyManager phone = c.getSystemService(TelephonyManager.class);
        SubscriptionManager sims = c.getSystemService(SubscriptionManager.class);
        try {
            List<SubscriptionInfo> list = sims == null ? null : sims.getActiveSubscriptionInfoList();
            if (list != null) for (SubscriptionInfo s : list) {
                int id = s.getSubscriptionId();
                if (Build.VERSION.SDK_INT >= 33) add(out, sims.getPhoneNumber(id));
                add(out, phone.createForSubscriptionId(id).getLine1Number());
                add(out, s.getNumber());
            }
            if (phone != null) add(out, phone.getLine1Number());
        } catch (SecurityException | UnsupportedOperationException ignored) {
            // 전화 기능이 없는 기기에서는 번호가 없는 것으로 봅니다.
        }
        return out;
    }

    private static void add(Set<String> out, String number) {
        String n = normalize(number);
        if (!n.isEmpty()) out.add(n);
    }

    /** +82 10-1234-5678을 01012345678로 맞춥니다. */
    static String normalize(String number) {
        if (number == null) return "";
        String n = number.replaceAll("[^0-9]", "");
        if (n.startsWith("82")) n = "0" + n.substring(2).replaceFirst("^0", "");
        return n;
    }

    static boolean isAdmin(Set<String> numbers) {
        for (String n : numbers) if (check(n) == BuildConfig.ADMIN_CHECK) return true;
        return false;
    }

    static int check(String number) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(("selfmarket-admin:" + number).getBytes(StandardCharsets.UTF_8));
            return ((h[0] & 0xff) << 8 | (h[1] & 0xff)) >> 2;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
