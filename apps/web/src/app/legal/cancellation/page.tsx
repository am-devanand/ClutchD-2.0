"use client";

import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";

export default function CancellationPage() {
  const { locale } = useI18n();
  const ta = locale === "ta";
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 text-ink">
      <div className="mb-6 rounded-lg border border-terracotta/40 bg-terracotta/10 px-4 py-3 text-sm font-medium">
        {ta
          ? "வரைவு ஆவணம் — பொது வெளியீட்டிற்கு முன் மனித/சட்ட மதிப்பாய்வு தேவை."
          : "Draft document — pending human legal review before public launch."}
      </div>
      <h1 className="text-3xl font-semibold tracking-tight">
        {ta ? "ரத்து மற்றும் பணத்திருப்பக் கொள்கை" : "Cancellation & Refund Policy"}
      </h1>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "ரத்துக் கட்டணங்கள் நிபந்தனைக்குட்பட்டவை; முன்பதிவு நிலை மற்றும் முன்னறிவிப்பு நேரத்தைப் பொறுத்து சர்வரால் கணக்கிடப்படுகின்றன."
          : "Cancellation fees are conditional and computed server-side from booking status and notice window."}
      </p>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "பணத்திருப்பக் கோரிக்கைகள் தணிக்கை செய்யப்பட்டு, உண்மையான கட்டண நுழைவாயில் சான்று அல்லது ஆபரேட்டர் உறுதிப்படுத்தலுக்குப் பின்பே பதிவு செய்யப்படுகின்றன."
          : "Refund requests are audited and marked refunded only after verified gateway evidence or explicitly attested manual reconciliation."}
      </p>
      <div className="mt-8">
        <Link href="/" className="text-sm font-medium text-teal underline">
          {ta ? "முகப்பிற்குத் திரும்புக" : "Back to home"}
        </Link>
      </div>
    </main>
  );
}
