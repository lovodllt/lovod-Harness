package io.github.lovodllt.lookout;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LookoutNotificationPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
