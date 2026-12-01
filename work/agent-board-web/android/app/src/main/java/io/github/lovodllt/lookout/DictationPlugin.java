package io.github.lovodllt.lookout;

import android.Manifest;
import android.app.Activity;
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
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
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
    private PluginCall activityCall;

    private enum Mode {
        ON_DEVICE, SERVICE, ACTIVITY, UNAVAILABLE;

        boolean mayUseNetwork() {
            return this == SERVICE || this == ACTIVITY;
        }
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("dictation", Context.MODE_PRIVATE);
    }

    private Mode mode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) return Mode.ON_DEVICE;
        if (SpeechRecognizer.isRecognitionAvailable(getContext())) return Mode.SERVICE;
        return speechIntent().resolveActivity(getContext().getPackageManager()) == null
            ? Mode.UNAVAILABLE : Mode.ACTIVITY;
    }

    private Intent speechIntent() {
        return new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
    }

    private boolean enabled(Mode mode) {
        return mode != Mode.UNAVAILABLE && preferences().getBoolean("enabled", false)
            && (!mode.mayUseNetwork() || preferences().getBoolean("allowSystem", false))
            && getPermissionState("microphone") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        Mode mode = mode();
        result.put("provider", "android");
        result.put("available", mode != Mode.UNAVAILABLE);
        result.put("enabled", enabled(mode));
        result.put("androidSystem", mode.mayUseNetwork());
        call.resolve(result);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        Boolean value = call.getBoolean("enabled");
        if (value == null) {
            call.reject("麦克风设置无效。");
        } else if (!value) {
            preferences().edit().putBoolean("enabled", false).remove("allowSystem").apply();
            main.post(() -> { cancelActive(); status(call); });
        } else if (mode() == Mode.UNAVAILABLE) {
            call.reject("此设备未向应用提供系统语音识别，可以使用输入法麦克风。");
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
        Mode mode = mode();
        boolean allowSystem = Boolean.TRUE.equals(call.getBoolean("allowSystem"));
        if (mode == Mode.UNAVAILABLE || (mode.mayUseNetwork() && !allowSystem)) {
            call.reject("系统识别方式已变化，请重新打开会话设置并确认。");
            return;
        }
        preferences().edit().putBoolean("enabled", true)
            .putBoolean("allowSystem", mode.mayUseNetwork() && allowSystem).apply();
        status(call);
    }

    @PluginMethod
    public void start(PluginCall call) {
        main.post(() -> startOnMainThread(call));
    }

    private void startOnMainThread(PluginCall call) {
        Mode mode = mode();
        if (!enabled(mode)) {
            call.reject("请在会话设置中启用系统语音识别并允许使用麦克风。");
            return;
        }
        if (active != null || activityCall != null) {
            call.reject("已有一段听写正在进行。");
            return;
        }
        try {
            if (mode == Mode.ACTIVITY) {
                activityCall = call;
                startActivityForResult(call, speechIntent(), "activityResult");
                return;
            }
            SpeechRecognizer recognizer = mode == Mode.ON_DEVICE
                ? SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext())
                : SpeechRecognizer.createSpeechRecognizer(getContext());
            Recognition recognition = new Recognition(call, recognizer);
            active = recognition;
            recognizer.setRecognitionListener(recognition);
            main.postDelayed(recognition.timeout, 60_000);
            recognizer.startListening(speechIntent());
        } catch (RuntimeException error) {
            activityCall = null;
            if (active != null) finish(active, null, "无法启动 Android 系统语音识别。");
            else call.reject("无法启动 Android 系统语音识别。");
        }
    }

    @ActivityCallback
    private void activityResult(PluginCall call, ActivityResult result) {
        if (call == null || call != activityCall) return;
        activityCall = null;
        if (result.getResultCode() == Activity.RESULT_CANCELED) {
            resolveText(call, "");
        } else if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            reportText(call, result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS));
        } else {
            call.reject("系统听写未返回结果，可以使用输入法自带的麦克风。");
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
        main.post(() -> {
            cancelActive();
            if (activityCall != null) {
                resolveText(activityCall, "");
                activityCall = null;
            }
            call.resolve();
        });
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
        } else resolveText(recognition.call, text);
    }

    private static void resolveText(PluginCall call, String text) {
        JSObject result = new JSObject();
        result.put("text", text);
        call.resolve(result);
    }

    private static String firstText(ArrayList<String> alternatives) {
        return alternatives == null || alternatives.isEmpty() ? "" : alternatives.get(0).trim();
    }

    private static void reportText(PluginCall call, ArrayList<String> alternatives) {
        String text = firstText(alternatives);
        if (text.isEmpty()) call.reject("没识别到文字，请再试一次。");
        else resolveText(call, text);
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
            String text = firstText(alternatives);
            if (text.isEmpty()) finish(this, null, "没识别到文字，请再试一次。");
            else finish(this, text, null);
        }

        @Override
        public void onError(int code) {
            String message = switch (code) {
                case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                    "当前系统语言的语音识别不可用，可以使用输入法自带的麦克风。";
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Lookout 没有麦克风权限。";
                case SpeechRecognizer.ERROR_AUDIO -> "无法录音，请检查系统麦克风开关。";
                case SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                    "没识别到文字，请再试一次。";
                default -> "Android 系统语音识别暂不可用，请重试。";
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
