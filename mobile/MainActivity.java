package io.github.xnin33.chatdemo;

import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.os.Bundle;
import android.view.Window;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments;
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia;
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private ValueCallback<Uri[]> pendingSelection;

    // Keep the picker limit aligned with MAX_COUNT in attachments.ts.
    private final ActivityResultLauncher<PickVisualMediaRequest> photos =
        registerForActivityResult(new PickMultipleVisualMedia(50), this::finishSelection);
    private final ActivityResultLauncher<String[]> documents =
        registerForActivityResult(new OpenMultipleDocuments(), this::finishSelection);

    private void finishSelection(List<Uri> uris) {
        ValueCallback<Uri[]> callback = pendingSelection;
        pendingSelection = null;
        if (callback != null) {
            callback.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
        }
    }

    @Override
    protected void onCreate(Bundle state) {
        supportRequestWindowFeature(Window.FEATURE_NO_TITLE);
        super.onCreate(state);
    }

    @Override
    protected void load() {
        registerPlugin(PhotoActions.class);
        super.load();

        getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public boolean onShowFileChooser(
                WebView view, ValueCallback<Uri[]> callback, FileChooserParams params
            ) {
                // Leave camera capture and single-file imports to Capacitor.
                if (params.isCaptureEnabled() || params.getMode() != FileChooserParams.MODE_OPEN_MULTIPLE) {
                    return super.onShowFileChooser(view, callback, params);
                }
                if (pendingSelection != null) {
                    callback.onReceiveValue(null);
                    return true;
                }

                pendingSelection = callback;
                String[] types = params.getAcceptTypes();
                try {
                    if (types.length == 1 && "image/*".equals(types[0])) {
                        photos.launch(new PickVisualMediaRequest.Builder()
                            .setMediaType(PickVisualMedia.ImageOnly.INSTANCE)
                            .build());
                    } else {
                        // Some supported source files have no Android MIME mapping.
                        // The web app validates extensions, sizes and counts on return.
                        documents.launch(new String[] { "*/*" });
                    }
                } catch (ActivityNotFoundException e) {
                    pendingSelection = null;
                    return super.onShowFileChooser(view, callback, params);
                }
                return true;
            }
        });
    }
}
