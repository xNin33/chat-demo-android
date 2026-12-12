package io.github.xnin33.chatdemo;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "PhotoActions")
public class PhotoActions extends Plugin {
    private OutputStream destination;

    @PluginMethod
    public void fullscreen(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(
                getActivity().getWindow(), getBridge().getWebView());
            if (call.getBoolean("enabled", false)) {
                bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                bars.hide(WindowInsetsCompat.Type.systemBars());
            } else {
                bars.show(WindowInsetsCompat.Type.systemBars());
                bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_DEFAULT);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void chooseDestination(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("type", "image/jpeg"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "photo.jpg"));
        startActivityForResult(call, intent, "onDestination");
    }

    @ActivityCallback
    private synchronized void onDestination(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            call.resolve();
            return;
        }
        closeDestination();
        try {
            destination = getContext().getContentResolver().openOutputStream(uri);
            if (destination == null) throw new IOException("No output stream");
            JSObject response = new JSObject();
            response.put("ready", true);
            call.resolve(response);
        } catch (IOException | SecurityException e) {
            call.reject("Cannot open destination", e);
        }
    }

    @PluginMethod
    public synchronized void writeChunk(PluginCall call) {
        if (destination == null) {
            call.reject("No destination");
            return;
        }
        try {
            destination.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            if (call.getBoolean("last", false)) {
                destination.close();
                destination = null;
            }
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            closeDestination();
            call.reject("Cannot save photo", e);
        }
    }

    private synchronized void closeDestination() {
        if (destination == null) return;
        try {
            destination.close();
        } catch (IOException ignored) {}
        destination = null;
    }

    @Override
    protected void handleOnDestroy() {
        closeDestination();
    }
}
