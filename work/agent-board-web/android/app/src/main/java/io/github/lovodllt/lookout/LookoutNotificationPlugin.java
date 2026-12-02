package io.github.lovodllt.lookout;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "LookoutNotifications", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class LookoutNotificationPlugin extends Plugin {
    private static final String QUESTION_CHANNEL = "lookout-questions";
    private static final String COMPLETED_CHANNEL = "lookout-completed";

    @Override
    public void load() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(QUESTION_CHANNEL, "提问提醒", NotificationManager.IMPORTANCE_HIGH));
            manager.createNotificationChannel(new NotificationChannel(COMPLETED_CHANNEL, "完成提醒", NotificationManager.IMPORTANCE_HIGH));
        }
    }

    private boolean granted() {
        return (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED)
            && NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", granted());
        call.resolve(result);
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationPermissionResult");
        } else {
            status(call);
        }
    }

    @PermissionCallback
    private void notificationPermissionResult(PluginCall call) {
        status(call);
    }

    @PluginMethod
    public void show(PluginCall call) {
        String kind = call.getString("kind", "");
        String taskId = call.getString("taskId", "");
        if (taskId.isEmpty() || (!"question".equals(kind) && !"completed".equals(kind))) {
            call.reject("Invalid session notification");
            return;
        }
        if (!granted()) {
            call.resolve();
            return;
        }

        boolean question = "question".equals(kind);
        String title = call.getString("title", "LOVOD-Lookout").replaceAll("[\r\n]+", " ").trim();
        if (title.length() > 140) title = title.substring(0, 140);
        Intent intent = new Intent(getContext(), MainActivity.class).setAction(Intent.ACTION_MAIN);
        PendingIntent open = PendingIntent.getActivity(getContext(), 0, intent, PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder notification = new NotificationCompat.Builder(getContext(), question ? QUESTION_CHANNEL : COMPLETED_CHANNEL)
            .setSmallIcon(R.drawable.lookout_notification)
            .setContentTitle(question ? "会话等你回答" : "会话已完成")
            .setContentText(title)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(open)
            .setAutoCancel(true);
        try {
            NotificationManagerCompat.from(getContext()).notify(kind + ":" + taskId, 1, notification.build());
            call.resolve();
        } catch (SecurityException error) {
            call.reject("System notification permission is unavailable", error);
        }
    }
}
