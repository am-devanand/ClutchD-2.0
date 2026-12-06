import type { CustomerDictionary } from "./en.ts";

export const ta: Record<keyof CustomerDictionary, string> = {
  "common.appName": "ClutchD",
  "common.tagline": "உங்கள் வசதிக்கேற்ப வாகன பராமரிப்பு",
  "common.continue": "தொடரவும்",
  "common.cancel": "ரத்து செய்",
  "common.save": "சேமி",
  "common.retry": "மீண்டும் முயற்சி",
  "common.loading": "ஏற்றுகிறது…",
  "common.error": "ஏதோ தவறு நடந்தது",
  "common.empty": "இங்கே எதுவும் இல்லை",
  "common.back": "பின்செல்",
  "common.close": "மூடு",
  "common.signOut": "வெளியேறு",
  "common.english": "English",
  "common.tamil": "தமிழ்",
  "common.offline": "நீங்கள் இணையத்தில் இல்லை",
  "common.required": "கட்டாயம்",
  "common.optional": "விருப்பம்",
  "common.seeAll": "அனைத்தையும் பார்",
  "common.refresh": "புதுப்பி",

  "auth.welcome.title": "ClutchD-க்கு வரவேற்கிறோம்",
  "auth.welcome.subtitle":
    "கோயம்புத்தூரில் நம்பகமான வாகன பராமரிப்பை பதிவு செய்யுங்கள், நேரலையில் கண்காணியுங்கள், பாதுகாப்பாக பணம் செலுத்துங்கள்.",
  "auth.welcome.signIn": "உள்நுழை",
  "auth.welcome.createAccount": "கணக்கு உருவாக்கு",

  "auth.login.title": "உள்நுழை",
  "auth.login.subtitle":
    "உங்கள் ClutchD கணக்கின் மின்னஞ்சல் மற்றும் கடவுச்சொல்லைப் பயன்படுத்துங்கள்.",
  "auth.login.email": "மின்னஞ்சல்",
  "auth.login.password": "கடவுச்சொல்",
  "auth.login.submit": "உள்நுழை",
  "auth.login.noAccount": "ClutchD-க்கு புதியவரா?",
  "auth.login.createAccount": "கணக்கு உருவாக்கு",
  "auth.login.forgot": "கடவுச்சொல் மறந்துவிட்டதா?",

  "auth.register.title": "உங்கள் கணக்கை உருவாக்குங்கள்",
  "auth.register.subtitle":
    "Customer மற்றும் Provider செயலிகளில் ஒரே கணக்கு பயன்படும்.",
  "auth.register.fullName": "முழு பெயர்",
  "auth.register.phone": "தொலைபேசி எண்",
  "auth.register.passwordHint": "குறைந்தது 10 எழுத்துகள்.",
  "auth.register.confirmPassword": "கடவுச்சொல்லை உறுதிப்படுத்து",
  "auth.register.submit": "கணக்கு உருவாக்கு",
  "auth.register.haveAccount": "ஏற்கனவே கணக்கு உள்ளதா?",
  "auth.register.signIn": "உள்நுழை",
  "auth.register.passwordMismatch": "கடவுச்சொற்கள் பொருந்தவில்லை.",
  "auth.register.passwordTooShort":
    "குறைந்தது 10 எழுத்துகளைப் பயன்படுத்துங்கள்.",
  "auth.register.emailInvalid": "சரியான மின்னஞ்சலை உள்ளிடுங்கள்.",

  "auth.restore.title": "உங்கள் அமர்வு மீட்டெடுக்கப்படுகிறது",
  "auth.restore.unavailable": "ClutchD-ஐ அணுக முடியவில்லை",
  "auth.restore.unavailableBody":
    "உங்கள் அமர்வு இன்னும் சேமிக்கப்பட்டுள்ளது. இணைப்பைச் சரிபார்த்து மீண்டும் முயற்சி செய்யுங்கள்.",

  "home.greeting": "வணக்கம், {name}",
  "home.subtitle": "இன்று உங்கள் வாகனத்திற்கு என்ன தேவை?",
  "home.services": "சேவைகள்",
  "home.activeBooking": "செயலில் உள்ள பதிவு",
  "home.noActiveBooking": "செயலில் பதிவு இல்லை",
  "home.noActiveBookingBody":
    "சேவையை பதிவு செய்தால் அதன் நிலை இங்கே தோன்றும்.",
  "home.bookService": "சேவையை பதிவு செய்",
  "home.vehicles": "உங்கள் வாகனங்கள்",
  "home.noVehicles": "உங்கள் முதல் வாகனத்தைச் சேர்க்கவும்",
  "home.noVehiclesBody":
    "சரியான சேவையை பதிவு செய்யவும், வாகன பதிவு எண்ணை பங்கிடவும் வாகனத்தைச் சேர்க்கவும்.",
  "home.addVehicle": "வாகனம் சேர்",
  "home.recentBookings": "சமீபத்திய பதிவுகள்",
  "home.viewBookings": "அனைத்து பதிவுகளையும் பார்",

  "bookings.title": "பதிவுகள்",
  "bookings.empty": "இன்னும் பதிவுகள் இல்லை",
  "bookings.emptyBody":
    "உங்கள் சேவை கோரிக்கைகளும் அவற்றின் நிலையும் இங்கே தோன்றும்.",
  "bookings.loadError": "உங்கள் பதிவுகளை ஏற்ற முடியவில்லை.",
  "bookings.bookingRef": "பதிவு {id}",
  "bookings.created": "{date} அன்று பதிவு செய்யப்பட்டது",
  "bookings.total": "மொத்தம்",
  "bookings.service": "சேவை",

  "vehicles.title": "வாகனங்கள்",
  "vehicles.empty": "இன்னும் வாகனங்கள் இல்லை",
  "vehicles.emptyBody":
    "எந்த வாகனத்தில் வேலை செய்கிறார்கள் என்பதை அறிய வாகனத்தைச் சேர்க்கவும்.",
  "vehicles.add": "வாகனம் சேர்",
  "vehicles.make": "உற்பத்தியாளர்",
  "vehicles.model": "மாடல்",
  "vehicles.plate": "பதிவு எண்",
  "vehicles.plateHint": "எடுத்துக்காட்டு: TN 38 AB 1234.",
  "vehicles.year": "ஆண்டு",
  "vehicles.fuel": "எரிபொருள்",
  "vehicles.transmission": "பரிமாற்றம்",
  "vehicles.colour": "நிறம்",
  "vehicles.nickname": "புனைப்பெயர்",
  "vehicles.save": "வாகனத்தை சேமி",
  "vehicles.added": "வாகனம் சேர்க்கப்பட்டது",
  "vehicles.loadError": "உங்கள் வாகனங்களை ஏற்ற முடியவில்லை.",
  "vehicles.plateInvalid": "சரியான இந்திய பதிவு எண்ணை உள்ளிடுங்கள்.",

  "account.title": "கணக்கு",
  "account.profile": "சுயவிவரம்",
  "account.language": "மொழி",
  "account.notifications": "அறிவிப்புகள்",
  "account.enableNotifications": "சேவை அறிவிப்புகளை இயக்கு",
  "account.notificationsEnabled":
    "இந்த சாதனத்தில் அறிவிப்புகள் இயக்கப்பட்டுள்ளன.",
  "account.notificationsDenied":
    "கணினி அமைப்புகளில் அறிவிப்புகள் தடுக்கப்பட்டுள்ளன.",
  "account.notificationsUnavailable":
    "இந்த build-க்கு push இன்னும் அமைக்கப்படவில்லை.",
  "account.signOut": "வெளியேறு",
  "account.signOutConfirm": "இந்த சாதனத்தில் ClutchD-இலிருந்து வெளியேறவா?",
  "account.deleteAccount": "கணக்கை நீக்கு",
  "account.deleteAccountNote":
    "கணக்கு நீக்கம் production-readiness கட்டத்திற்கு திட்டமிடப்பட்டுள்ளது. இப்போது தரவை நீக்க support-ஐ தொடர்பு கொள்ளுங்கள்.",
  "account.version": "பதிப்பு {version}",
  "account.privacy": "தனியுரிமை",
  "account.terms": "விதிமுறைகள்",

  "tabs.home": "முகப்பு",
  "tabs.bookings": "பதிவுகள்",
  "tabs.vehicles": "வாகனங்கள்",
  "tabs.account": "கணக்கு",

  "errors.network":
    "உங்கள் இணைய இணைப்பைச் சரிபார்த்து மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.timeout": "கோரிக்கை அதிக நேரம் எடுத்தது. மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.invalid_credentials": "மின்னஞ்சல் அல்லது கடவுச்சொல் தவறானது.",
  "errors.rate_limited":
    "அதிக முயற்சிகள். சிறிது நேரம் கழித்து மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.validation_error": "நீங்கள் உள்ளிட்ட விவரங்களைச் சரிபார்க்கவும்.",
  "errors.unauthorized": "மீண்டும் உள்நுழையவும்.",
  "errors.invalid_refresh":
    "உங்கள் அமர்வு காலாவதியானது. மீண்டும் உள்நுழையவும்.",
  "errors.refresh_reused":
    "பாதுகாப்பு காரணமாக உங்கள் அமர்வு முடிக்கப்பட்டது. மீண்டும் உள்நுழையவும்.",
  "errors.refresh_expired":
    "உங்கள் அமர்வு காலாவதியானது. மீண்டும் உள்நுழையவும்.",
  "errors.session_revoked":
    "உங்கள் அமர்வு முடிக்கப்பட்டது. மீண்டும் உள்நுழையவும்.",
  "errors.forbidden": "இந்த செயலுக்கு உங்களுக்கு அனுமதி இல்லை.",
  "errors.not_found": "நீங்கள் தேடியதைக் கண்டுபிடிக்க முடியவில்லை.",
  "errors.invalid_status": "இந்த செயல் இப்போது கிடைக்கவில்லை.",
  "errors.malformed": "சேவையகம் எதிர்பாராத பதிலை அனுப்பியது.",
  "errors.storage": "இந்த சாதனத்தில் பாதுகாப்பான சேமிப்பு கிடைக்கவில்லை.",
  "errors.missing_api_url": "செயலிக்கு API முகவரி அமைப்பு இல்லை.",
  "errors.generic": "ஏதோ தவறு நடந்தது. மீண்டும் முயற்சி செய்யுங்கள்.",
};
