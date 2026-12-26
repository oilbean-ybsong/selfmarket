package io.github.oilbeanybsong.selfmarket;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 안드로이드 설치 프로그램이 보내는 결과를 받습니다. */
public class InstallReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Installer.onResult(context, intent);
    }
}
