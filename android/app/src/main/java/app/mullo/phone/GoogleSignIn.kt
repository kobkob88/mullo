package app.mullo.phone

import android.os.CancellationSignal
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import android.webkit.JavascriptInterface
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import org.json.JSONObject

object GoogleSignIn {
    const val WEB_CLIENT_ID = "YOUR-GOOGLE-CLIENT-ID.apps.googleusercontent.com"

    private const val ON = true
    val available get() = ON && WEB_CLIENT_ID.isNotEmpty()

    fun start(activity: MainActivity, nonceHash: String, done: (String) -> Unit) {
        val fail = { message: String, cancelled: Boolean ->
            done(JSONObject().put("error", message).put("cancelled", cancelled).toString())
        }
        if (!available) return fail("Google sign-in isn't set up in this build.", false)
        if (!Regex("[0-9a-f]{64}").matches(nonceHash)) return fail("Bad sign-in request.", false)
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(GetSignInWithGoogleOption.Builder(WEB_CLIENT_ID).setNonce(nonceHash).build())
            .build()
        CredentialManager.create(activity).getCredentialAsync(
            activity, request, CancellationSignal(), activity.mainExecutor,
            object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                override fun onResult(result: GetCredentialResponse) {
                    val cred = result.credential
                    if (cred is CustomCredential && cred.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                        val token = runCatching { GoogleIdTokenCredential.createFrom(cred.data).idToken }.getOrNull()
                        if (token != null) return done(JSONObject().put("idToken", token).toString())
                    }
                    fail("Google sent back something unexpected.", false)
                }

                override fun onError(e: GetCredentialException) = when (e) {
                    is GetCredentialCancellationException -> fail("Cancelled", true)
                    is NoCredentialException -> fail("No Google account on this phone. Add one in the phone's settings, or use your email.", false)
                    else -> fail(e.message ?: "Google sign-in didn't work. Try again, or use your email.", false)
                }
            },
        )
    }
}

class MulloGoogleJs(private val activity: MainActivity) {
    @JavascriptInterface
    fun available(): Boolean = GoogleSignIn.available

    @JavascriptInterface
    fun signIn(nonceHash: String) {
        activity.runOnUiThread { GoogleSignIn.start(activity, nonceHash, activity::sendGoogleResult) }
    }
}
