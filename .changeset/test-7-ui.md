---
"@maetek/kinetik-ui": patch
---

`DynamicProductConfigurator` shows the `label` from `fulfillmentConfig.serviceTiers` instead of the tier code in the options of `vehicleTier`, `serviceTier` and any `enum` field with `'x-kinetik-widget': 'tier_select'` (`#168`). The submitted value is still the `enum` value, and a value without a matching tier is shown as before.
