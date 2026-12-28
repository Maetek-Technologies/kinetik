# Retail with stock

Starter: `assets/starters/retail`

```text
Cart -> Checkout -> Paid -> Shipped -> Refunded | Returned (restocked)
           |          |
           v          v
       Cancelled   Refunded (cancelled before shipping, restocked)
```

## Decisions in the starter

- **Stock is reserved at `START_CHECKOUT`** for 15 minutes, and the state times out after the same 15 minutes. Keep `ttlSeconds` and `afterSeconds` equal.
- **`CAPTURE_PAYMENT` marks reserved stock as sold.** `COMMIT_INVENTORY` is only for orders without a payment.
- **Refunding and restocking are separate choices.** `REFUND` leaves stock alone. `ACCEPT_RETURN` adds `RELEASE_INVENTORY`. Use the first when goods are damaged or lost.

## What to know

- **Set the stock first.** An SKU without a stock level cannot be reserved and answers `409 OUT_OF_STOCK`.

  ```ts
  await admin.admin.setStock('AERO-RUN-42', 50); // the count after a stocktake
  await admin.admin.adjustStock('AERO-RUN-42', 20); // a delivery; not safe to retry blindly
  ```

- **Only workflows with `RESERVE_INVENTORY` protect stock.** `inventoryTracking: true` alone does nothing.
- **The price does not multiply by quantity by itself.** Use `add_per_unit` on the fact `quantity`.
- **Rules cannot see the running total**, so "free shipping over $100" cannot be a condition. The starter uses quantity. Otherwise compute it on the server as a metric.
- **One SKU per product.** Sizes and colors are separate products. Products can share stock by sharing `sku`.
- **One product per order.** For real carts, use a store platform.
- **Tax by address** is not built in. Compute the rate on the server and choose between rules, or use a tax service and pass its amount as a metric.
- Customers see `inventory.inStock`, never the count.

To try the starter in chaos mode, `run.json` seeds stock with `"stock": { "AERO-RUN-42": 5 }`.
