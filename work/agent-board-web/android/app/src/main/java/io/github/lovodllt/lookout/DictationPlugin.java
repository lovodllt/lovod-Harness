package io.github.lovodllt.lookout;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Locale;

@CapacitorPlugin(name = "LookoutDictation", permissions = {
    @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
})
public class DictationPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Recognition active;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("dictation", Context.MODE_PRIVATE);
    }

    private boolean available() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
    }

    private boolean enabled() {
        return preferences().getBoolean("enabled", false)
            && getPermissionState("microphone") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("provider", "android");
        result.put("available", available());
        result.put("enabled", enabled());
        call.resolve(result);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        Boolean value = call.getBoolean("enabled");
        if (value == null) {
            call.reject("麦克风设置无效。");
        } else if (!value) {
            preferences().edit().putBoolean("enabled", false).apply();
            main.post(() -> { cancelActive(); status(call); });
        } else if (!available()) {
            call.reject("此设备未提供设备端语音识别。");
        } else if (getPermissionState("microphone") == PermissionState.GRANTED) {
            saveEnabled(call);
        } else {
            requestPermissionForAlias("microphone", call, "microphoneGranted");
        }
    }

    @PermissionCallback
    private void microphoneGranted(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("请在 Android 的应用权限中允许 Lookout 使用麦克风。");
            return;
        }
        saveEnabled(call);
    }

    private void saveEnabled(PluginCall call) {
        preferences().edit().putBoolean("enabled", true).apply();
        status(call);
    }

    @PluginMethod
    public void start(PluginCall call) {
        main.post(() -> startOnMainThread(call));
    }

    private void startOnMainThread(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !available() || !enabled()) {
            call.reject("请在会话设置中启用设备端语音识别并允许使用麦克风。");
            return;
        }
        if (active != null) {
            call.reject("已有一段听写正在进行。");
            return;
        }
        try {
            SpeechRecognizer recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            Recognition recognition = new Recognition(call, recognizer);
            active = recognition;
            recognizer.setRecognitionListener(recognition);
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
            main.postDelayed(recognition.timeout, 60_000);
            recognizer.startListening(intent);
        } catch (RuntimeException error) {
            if (active != null) finish(active, null, "无法启动 Android 设备端识别。");
            else call.reject("无法启动 Android 设备端识别。");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (active != null) {
                try { active.recognizer.stopListening(); }
                catch (RuntimeException error) { finish(active, null, "无法结束听写，请重试。"); }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> { cancelActive(); call.resolve(); });
    }

    @Override
    protected void handleOnPause() {
        cancelActive();
    }

    @Override
    protected void handleOnDestroy() {
        cancelActive();
    }

    private void cancelActive() {
        if (active != null) finish(active, "", null);
    }

    private void finish(Recognition recognition, String text, String error) {
        if (active != recognition) return;
        active = null;
        main.removeCallbacks(recognition.timeout);
        recognition.recognizer.destroy();
        if (error != null) {
            recognition.call.reject(error);
        } else {
            JSObject result = new JSObject();
            result.put("text", text);
            recognition.call.resolve(result);
        }
    }

    private class Recognition implements RecognitionListener {
        private final PluginCall call;
        private final SpeechRecognizer recognizer;
        private final Runnable timeout = () -> finish(this, null, "听写超时，请再试一次。");

        Recognition(PluginCall call, SpeechRecognizer recognizer) {
            this.call = call;
            this.recognizer = recognizer;
        }

        @Override
        public void onResults(Bundle results) {
            ArrayList<String> alternatives = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String text = alternatives == null || alternatives.isEmpty() ? "" : alternatives.get(0).trim();
            if (text.isEmpty()) finish(this, null, "没识别到文字，请再试一次。");
            else finish(this, text, null);
        }

        @Override
        public void onError(int code) {
            String message = switch (code) {
                case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                    "当前系统语言的设备端识别不可用，可以使用输入法自带的麦克风。";
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Lookout 没有麦克风权限。";
                case SpeechRecognizer.ERROR_AUDIO -> "无法录音，请检查系统麦克风开关。";
                case SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                    "没识别到文字，请再试一次。";
                default -> "Android 设备端识别暂不可用，请重试。";
            };
            finish(this, null, message);
        }

        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rms) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onPartialResults(Bundle results) {}
        @Override public void onEvent(int type, Bundle params) {}
    }
}
