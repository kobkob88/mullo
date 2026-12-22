package app.mullo.phone

import android.webkit.JavascriptInterface
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import org.json.JSONArray
import org.json.JSONObject

class PlayStore(private val activity: MainActivity) : PurchasesUpdatedListener {
    companion object {
        val PRODUCTS = mapOf("pro" to "app.mullo.pro.monthly", "max" to "app.mullo.max.monthly")
        const val BASE_PLAN = "monthly"
        private val USER_ID = Regex("[0-9a-fA-F-]{36}")
    }

    private val client = BillingClient.newBuilder(activity)
        .setListener(this)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().enablePrepaidPlans().build())
        .build()
    private val waitingForConnection = mutableListOf<(String?) -> Unit>()
    private var connecting = false
    private var buying: ((JSONObject) -> Unit)? = null

    private fun answer(fields: Map<String, Any?>) = JSONObject(fields.filterValues { it != null })
    private fun error(message: String) = answer(mapOf("error" to message))
    private fun problem(r: BillingResult) = when (r.responseCode) {
        BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE, BillingClient.BillingResponseCode.SERVICE_DISCONNECTED,
        BillingClient.BillingResponseCode.NETWORK_ERROR -> "Google Play can't be reached. Check the connection and try again."
        BillingClient.BillingResponseCode.BILLING_UNAVAILABLE -> "Google Play billing isn't available on this phone or for this Google account."
        BillingClient.BillingResponseCode.ITEM_UNAVAILABLE -> "That plan isn't on sale in your country yet."
        else -> "Google Play didn't finish (${r.responseCode}). Try again."
    }

    private fun connected(then: (String?) -> Unit) {
        if (client.isReady) return then(null)
        waitingForConnection.add(then)
        if (connecting) return
        connecting = true
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(r: BillingResult) = activity.runOnUiThread {
                connecting = false
                val why = if (r.responseCode == BillingClient.BillingResponseCode.OK) null else problem(r)
                val all = waitingForConnection.toList()
                waitingForConnection.clear()
                all.forEach { it(why) }
            }

            override fun onBillingServiceDisconnected() {}
        })
    }

    fun ask(op: String, args: JSONArray, done: (JSONObject) -> Unit) = activity.runOnUiThread {
        connected { why ->
            if (why != null) return@connected done(error(why))
            when (op) {
                "products" -> products(done)
                "buy" -> buy(args.optString(0), args.optString(1), done)
                "current", "restore" -> current(done)
                "acknowledge" -> acknowledge(args.optString(0), done)
                else -> done(error("Unknown ask."))
            }
        }
    }

    private fun details(done: (Map<String, ProductDetails>?, String?) -> Unit) {
        val params = QueryProductDetailsParams.newBuilder().setProductList(PRODUCTS.values.map {
            QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(BillingClient.ProductType.SUBS).build()
        }).build()
        client.queryProductDetailsAsync(params) { r, result ->
            activity.runOnUiThread {
                if (r.responseCode != BillingClient.BillingResponseCode.OK) return@runOnUiThread done(null, problem(r))
                done(result.productDetailsList.associateBy { it.productId }, null)
            }
        }
    }

    private fun baseOffer(d: ProductDetails) =
        d.subscriptionOfferDetails?.firstOrNull { it.basePlanId == BASE_PLAN && it.offerId == null }

    private fun products(done: (JSONObject) -> Unit) = details { found, why ->
        if (found == null) return@details done(error(why ?: "Google Play didn't answer."))
        val plans = JSONObject()
        for ((plan, id) in PRODUCTS) {
            val d = found[id] ?: continue
            val price = baseOffer(d)?.pricingPhases?.pricingPhaseList?.lastOrNull()?.formattedPrice ?: continue
            plans.put(plan, answer(mapOf("price" to price, "name" to d.name, "description" to d.description)))
        }
        done(if (plans.length() == 0) error("Mullo's plans aren't in Google Play yet.") else answer(mapOf("plans" to plans)))
    }

    private fun owned(done: (List<Purchase>?, String?) -> Unit) {
        val params = QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        client.queryPurchasesAsync(params) { r, list ->
            activity.runOnUiThread {
                if (r.responseCode != BillingClient.BillingResponseCode.OK) return@runOnUiThread done(null, problem(r))
                done(list.filter { p -> p.purchaseState == Purchase.PurchaseState.PURCHASED && p.products.any { it in PRODUCTS.values } }, null)
            }
        }
    }

    private fun receipts(list: List<Purchase>) =
        JSONArray(list.map { JSONObject().put("receipt", it.originalJson).put("signature", it.signature) })

    private fun current(done: (JSONObject) -> Unit) = owned { list, why ->
        done(if (list == null) error(why ?: "Google Play didn't answer.") else answer(mapOf("purchases" to receipts(list))))
    }

    private fun buy(userId: String, plan: String, done: (JSONObject) -> Unit) {
        if (!USER_ID.matches(userId)) return done(error("Sign in first."))
        val productId = PRODUCTS[plan] ?: return done(error("Unknown plan."))
        if (buying != null) return done(error("Google Play's sheet is already open."))
        details { found, why ->
            val d = found?.get(productId) ?: return@details done(error(why ?: "That plan isn't in Google Play yet."))
            val offer = baseOffer(d) ?: return@details done(error("That plan isn't on sale in your country yet."))
            owned { list, why2 ->
                if (list == null) return@owned done(error(why2 ?: "Google Play didn't answer."))
                list.firstOrNull { productId in it.products }?.let { return@owned done(answer(mapOf("purchases" to receipts(listOf(it))))) }
                val flow = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(listOf(
                        BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(d).setOfferToken(offer.offerToken).build(),
                    ))
                    .setObfuscatedAccountId(userId.lowercase())
                list.firstOrNull()?.let { old ->
                    val up = plan == "max"
                    flow.setSubscriptionUpdateParams(
                        BillingFlowParams.SubscriptionUpdateParams.newBuilder()
                            .setOldPurchaseToken(old.purchaseToken)
                            .setSubscriptionReplacementMode(
                                if (up) BillingFlowParams.SubscriptionUpdateParams.ReplacementMode.CHARGE_PRORATED_PRICE
                                else BillingFlowParams.SubscriptionUpdateParams.ReplacementMode.DEFERRED,
                            )
                            .build(),
                    )
                }
                buying = done
                val r = client.launchBillingFlow(activity, flow.build())
                if (r.responseCode != BillingClient.BillingResponseCode.OK) {
                    buying = null
                    done(error(problem(r)))
                }
            }
        }
    }

    override fun onPurchasesUpdated(r: BillingResult, purchases: MutableList<Purchase>?) = activity.runOnUiThread {
        val done = buying
        buying = null
        val mine = purchases.orEmpty().filter { p -> p.products.any { it in PRODUCTS.values } }
        val result = when (r.responseCode) {
            BillingClient.BillingResponseCode.OK -> when {
                mine.any { it.purchaseState == Purchase.PurchaseState.PURCHASED } ->
                    answer(mapOf("purchases" to receipts(mine.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED })))
                mine.any { it.purchaseState == Purchase.PurchaseState.PENDING } -> answer(mapOf("pending" to true))
                else -> error("Google Play didn't finish the purchase.")
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> answer(mapOf("cancelled" to true))
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> null
            else -> error(problem(r))
        }
        when {
            done == null -> activity.sendStoreResult(null, null)
            result != null -> done(result)
            else -> current(done)
        }
    }

    private fun acknowledge(token: String, done: (JSONObject) -> Unit) {
        if (token.isBlank()) return done(error("No purchase."))
        client.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(token).build()) { r ->
            done(
                if (r.responseCode == BillingClient.BillingResponseCode.OK) answer(mapOf("ok" to true))
                else error(problem(r)),
            )
        }
    }

    fun end() = client.endConnection()
}

class MulloPlayJs(private val activity: MainActivity, private val store: PlayStore) {
    @JavascriptInterface
    fun ask(id: String, op: String, args: String) {
        val list = runCatching { JSONArray(args) }.getOrElse { JSONArray() }
        store.ask(op, list) { activity.sendStoreResult(id, it) }
    }
}
