"use client";

import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";

export default function PrivacyPage() {
  const { locale } = useI18n();
  const ta = locale === "ta";
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 text-ink">
      <div className="mb-6 rounded-lg border border-terracotta/40 bg-terracotta/10 px-4 py-3 text-sm font-medium">
        {ta
          ? "வரைவு ஆவணம் — பொது வெளியீட்டிற்கு முன் மனித/சட்ட மதிப்பாய்வு தேவை (DPDP சட்டம்)."
          : "Draft document — pending human legal review before public launch (DPDP Act alignment)."}
      </div>
      <h1 className="text-3xl font-semibold tracking-tight">
        {ta ? "தனியுரிமைக் கொள்கை மற்றும் தரவுத் தக்கவைப்பு" : "Privacy Policy & Data Retention"}
      </h1>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "உங்கள் கணக்குத் தரவை /api/v1/me/export மூலம் பதிவிறக்கலாம் மற்றும் /api/v1/me/delete-request மூலம் கணக்கு செயலிழப்பைக் கோரலாம்."
          : "You may export your account records via /api/v1/me/export and request account deactivation via /api/v1/me/delete-request."}
      </p>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "வரி மற்றும் தணிக்கை இணக்கத்திற்காகத் தேவையான முன்பதிவு மற்றும் கட்டணப் பதிவுகள் அங்கீகரிக்கப்பட்ட தக்கவைப்புக் கொள்கையின்படி பாதுகாக்கப்படும். சட்ட ஒப்புதல் இன்றி KYC ஆவணங்கள் தானாக அழிக்கப்படுவதில்லை."
          : "Booking and payment records required for tax and audit compliance are retained under approved policy. KYC evidence is not automatically deleted until retention enforcement is explicitly approved and enabled."}
      </p>
      <div className="mt-8">
        <Link href="/" className="text-sm font-medium text-teal underline">
          {ta ? "முகப்பிற்குத் திரும்புக" : "Back to home"}
        </Link>
      </div>
    </main>
  );
}
