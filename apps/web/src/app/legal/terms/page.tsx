"use client";

import Link from "next/link";
import { useI18n } from "@/components/i18n-provider";

export default function TermsPage() {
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
        {ta ? "சேவை விதிமுறைகள்" : "Terms of Service"}
      </h1>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "ClutchD 2.0 என்பது தமிழ்நாட்டின் கோயம்புத்தூர் நகரத்தை முதன்மைப்படுத்திய வாகன பராமரிப்பு மற்றும் மெக்கானிக் முன்பதிவு தளமாகும். அனைத்து விலைகளும் இந்திய ரூபாயில் (INR) சர்வரால் கணக்கிடப்படுகின்றன."
          : "ClutchD 2.0 is a vehicle-care and mechanic-booking platform initially serving Coimbatore, Tamil Nadu. All booking estimates, taxes (GST), and invoices are calculated server-side in INR."}
      </p>
      <p className="mt-4 leading-7 text-ink/80">
        {ta
          ? "வழங்குநர்கள் சேவையை ஏற்பதற்கு முன் KYC ஆவணச் சரிபார்ப்பை முடிக்க வேண்டும்."
          : "Providers must complete KYC evidence verification before accepting bookings."}
      </p>
      <div className="mt-8">
        <Link href="/" className="text-sm font-medium text-teal underline">
          {ta ? "முகப்பிற்குத் திரும்புக" : "Back to home"}
        </Link>
      </div>
    </main>
  );
}
