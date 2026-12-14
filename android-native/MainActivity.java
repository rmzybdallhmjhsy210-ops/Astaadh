package com.athar.whatsapprecovery;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WhatsAppRecoveryPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
