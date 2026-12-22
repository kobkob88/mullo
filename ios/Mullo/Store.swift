import Foundation
import StoreKit
import UIKit

@MainActor
final class Store {
    static let shared = Store()
    static let productId = "app.mullo.pro.monthly"
    static let plans = ["pro": productId, "max": "app.mullo.max.month"]
    private var updates: Task<Void, Never>?

    private static func answer(_ fields: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: fields)) ?? Data("{}".utf8)
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    func start() {
        updates = Task.detached {
            for await result in Transaction.updates {
                if case .verified(let transaction) = result { await transaction.finish() }
            }
        }
    }

    private func product(_ id: String = "app.mullo.pro.monthly") async throws -> Product? {
        try await Product.products(for: [id]).first
    }

    private static func info(_ product: Product) -> [String: Any] {
        ["price": product.displayPrice, "name": product.displayName, "description": product.description]
    }

    func productInfo() async -> String {
        do {
            guard let product = try await product() else { return Self.answer(["error": "Mullo Pro isn't in the App Store yet."]) }
            return Self.answer(Self.info(product))
        } catch {
            return Self.answer(["error": "The App Store didn't answer. Try again."])
        }
    }

    func productsInfo() async -> String {
        do {
            let found = try await Product.products(for: Array(Self.plans.values))
            var plans: [String: Any] = [:]
            for (plan, id) in Self.plans {
                if let product = found.first(where: { $0.id == id }) { plans[plan] = Self.info(product) }
            }
            return plans.isEmpty ? Self.answer(["error": "Mullo's plans aren't in the App Store yet."]) : Self.answer(["plans": plans])
        } catch {
            return Self.answer(["error": "The App Store didn't answer. Try again."])
        }
    }

    func buy(userId: String, plan: String = "pro") async -> String {
        guard let account = UUID(uuidString: userId) else { return Self.answer(["error": "Sign in first."]) }
        guard let id = Self.plans[plan] else { return Self.answer(["error": "Unknown plan."]) }
        do {
            guard let product = try await product(id) else { return Self.answer(["error": "That plan isn't in the App Store yet."]) }
            switch try await product.purchase(options: [.appAccountToken(account)]) {
            case .success(let result):
                guard case .verified(let transaction) = result else { return Self.answer(["error": "The App Store couldn't confirm this purchase."]) }
                await transaction.finish()
                return Self.answer(["transactionId": String(transaction.id), "jws": result.jwsRepresentation])
            case .userCancelled:
                return Self.answer(["cancelled": true])
            case .pending:
                return Self.answer(["pending": true])
            @unknown default:
                return Self.answer(["error": "The App Store didn't finish the purchase."])
            }
        } catch {
            return Self.answer(["error": "The purchase didn't go through: \(error.localizedDescription)"])
        }
    }

    func current() async -> String {
        var ids: [String] = []
        var jws: [String: String] = [:]
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result, Self.plans.values.contains(transaction.productID) {
                ids.append(String(transaction.id))
                jws[String(transaction.id)] = result.jwsRepresentation
            }
        }
        return Self.answer(["ids": ids, "jws": jws])
    }

    func restore() async -> String {
        do { try await AppStore.sync() } catch { return Self.answer(["error": "The App Store didn't answer. Try again."]) }
        return await current()
    }

    func manage() {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        Task { try? await AppStore.showManageSubscriptions(in: scene) }
    }
}
