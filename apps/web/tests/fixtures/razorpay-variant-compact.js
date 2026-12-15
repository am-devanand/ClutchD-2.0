/* Deterministic fixture captured from https://checkout.razorpay.com/v1/checkout.js (64 KB variant).
 * Compact build: a 101-byte overlay block, a separate 555-byte mobile-layout stylesheet
 * appended via textContent, and a 214-byte loader attribute.
 * The exact strings matter: their SHA-256 values are pinned in
 * apps/web/src/lib/razorpay-hashes.ts. Regenerate only from a real
 * checkout.js and update the pinned variant deliberately.
 */

const styleBlock = "<style>@keyframes rzp-rot{to{transform:rotate(360deg)}}.razorpay-container>iframe{min-height:100%!important}</style>";
const mobileStylesheet = ".razorpay-checkout-frame.razorpay-mobile-layout{max-width:450px!important;height:90vh!important;min-height:0!important;max-height:900px!important;position:fixed!important;top:50%!important;left:50%!important;transform:translate(-50%,-50%)!important;border-radius:16px!important;overflow:hidden!important}@media(max-width:450px){.razorpay-checkout-frame.razorpay-mobile-layout{max-width:100%!important;width:100%!important;height:100%!important;max-height:100%!important;top:0!important;left:0!important;transform:none!important;border-radius:0!important}}";
const styleAttribute = "margin:-25px 0 0 -25px;height:50px;width:50px;animation:rzp-rot 1s infinite linear;border:1px solid rgba(255,255,255,0.2);border-top-color:rgba(255,255,255,0.7);border-radius:50%;position:absolute;left:50%;top:50%;";

export { styleBlock, mobileStylesheet, styleAttribute };
