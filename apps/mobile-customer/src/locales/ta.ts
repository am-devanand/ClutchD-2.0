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
  "auth.restore.storageBody":
    "இந்த சாதனத்தில் பாதுகாப்பான சேமிப்பைத் திறக்க முடியவில்லை, எனவே சேமித்த அமர்வைப் படிக்க முடியாது. மீண்டும் உள்நுழையலாம், ஆனால் அது சேமிக்கப்படாமல் போகலாம்.",
  "auth.restore.signIn": "பதிலாக உள்நுழைக",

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
  "bookings.notQuoted": "இன்னும் விலை நிர்ணயிக்கப்படவில்லை",
  "bookings.service": "சேவை",
  "bookings.openBooking": "{title} திற",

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
  "account.storageWarning":
    "இந்த சாதனத்தால் உங்கள் அமர்வைப் பாதுகாப்பாகச் சேமிக்க முடியவில்லை. செயலியை மூடிய பின் மீண்டும் உள்நுழைய வேண்டியிருக்கலாம்.",

  "book.title": "சேவையைப் பதிவு செய்",
  "book.step.issue": "என்ன பிரச்சினை?",
  "book.step.vehicle": "வாகனம்",
  "book.step.location": "சேவை முகவரி",
  "book.step.estimate": "மதிப்பீடு",
  "book.stepOf": "படி {current} / {total}",
  "book.next": "தொடரவும்",
  "book.back": "பின்செல்",
  "book.issue.title": "பொதுவான பிரச்சினைகள்",
  "book.issue.services": "சேவைகள்",
  "book.issue.description": "பிரச்சினையை விவரிக்கவும்",
  "book.issue.descriptionHint": "விருப்பம், ஆனால் வழங்குநர் தயாராக வர உதவும்.",
  "book.issue.select":
    "தொடர ஒரு பிரச்சினை அல்லது சேவையைத் தேர்ந்தெடுக்கவும்.",
  "book.issue.selected": "தேர்ந்தெடுக்கப்பட்டது",
  "book.vehicle.title": "எந்த வாகனம்?",
  "book.vehicle.empty": "தொடர உங்கள் வாகனத்தைச் சேர்க்கவும்.",
  "book.vehicle.add": "வாகனம் சேர்",
  "book.vehicle.addTitle": "புதிய வாகனம்",
  "book.vehicle.make": "உற்பத்தியாளர்",
  "book.vehicle.model": "மாடல்",
  "book.vehicle.plate": "பதிவு எண்",
  "book.vehicle.nickname": "புனைப்பெயர்",
  "book.vehicle.save": "வாகனத்தைச் சேமி",
  "book.vehicle.saved": "வாகனம் சேர்க்கப்பட்டது.",
  "book.location.title": "எங்கு வர வேண்டும்?",
  "book.location.mapLabel": "சேவை இருப்பிட வரைபடம்",
  "book.location.markerLabel": "தேர்ந்தெடுத்த சேவை இருப்பிடம்",
  "book.location.subtitle":
    "பின்னை இழுக்கவும், முகவரியைத் தேடவும், அல்லது தற்போதைய இருப்பிடத்தைப் பயன்படுத்தவும்.",
  "book.location.search": "முகவரியைத் தேடு",
  "book.location.searchAction": "தேடு",
  "book.location.useCurrent": "என் இருப்பிடத்தைப் பயன்படுத்து",
  "book.location.locating": "உங்களைக் கண்டறிகிறது…",
  "book.location.permissionDenied":
    "இருப்பிட அனுமதி மறுக்கப்பட்டது. முகவரியைத் தேடவும் அல்லது பின்னை இழுக்கவும்.",
  "book.location.permissionTitle": "இருப்பிடத்தை அனுமதிக்கவா?",
  "book.location.permissionBody":
    "சேவை பின்னை வைக்க மட்டுமே உங்கள் இருப்பிடத்தைப் பயன்படுத்துகிறோம். தேடவும் அல்லது பின்னை இழுக்கவும் முடியும்.",
  "book.location.mapUnavailable":
    "இந்த build-இல் ஊடாடும் வரைபடம் அமைக்கப்படவில்லை. முகவரியைத் தேடவும் அல்லது தற்போதைய இருப்பிடத்தைப் பயன்படுத்தவும்.",
  "book.location.outOfArea":
    "இந்தப் பகுதியில் இன்னும் சேவை இல்லை. பின்னை கோயம்புத்தூருக்குள் நகர்த்தவும்.",
  "book.location.addressUnavailable":
    "இந்த இடத்திற்கு முகவரி கிடைக்கவில்லை. தொடரலாம்.",
  "book.location.confirm": "இந்த இருப்பிடத்தை உறுதி செய்",
  "book.location.confirmed": "இருப்பிடம் உறுதி செய்யப்பட்டது",
  "book.location.chooseFirst":
    "முதலில் வரைபடத்தில் ஒரு இடத்தைத் தேர்ந்தெடுக்கவும், முகவரியைத் தேடவும் அல்லது தற்போதைய இருப்பிடத்தைப் பயன்படுத்தவும்.",
  "book.location.searchTooShort":
    "குறைந்தது சில எழுத்துகளைத் தட்டச்சு செய்யவும்.",
  "book.location.searchUnavailable":
    "முகவரித் தேடல் இப்போது கிடைக்கவில்லை. வரைபடம் அல்லது தற்போதைய இருப்பிடத்தை முயற்சிக்கவும்.",
  "book.location.searchLimited":
    "அதிக தேடல்கள். {seconds} வினாடிகளில் மீண்டும் முயற்சி செய்யவும்.",
  "book.location.noResults":
    "பொருத்தங்கள் இல்லை. அடையாளம் அல்லது பகுதிப் பெயரை முயற்சிக்கவும்.",
  "book.location.searchDegraded": "வரையறுக்கப்பட்ட முடிவுகள் காட்டப்படுகின்றன.",
  "book.location.manual": "முகவரியை உள்ளிடவும்",
  "book.location.manualHint":
    "வரைபடத்தில் கண்டுபிடித்து பின்னை நுட்பமாக்கலாம்.",
  "book.location.resolve": "வரைபடத்தில் கண்டுபிடி",
  "book.schedule.title": "எப்போது?",
  "book.schedule.now": "கூடிய விரைவில்",
  "book.schedule.in2h": "2 மணி நேரத்தில்",
  "book.schedule.tomorrow": "நாளை காலை",
  "book.schedule.minNotice":
    "திட்டமிட்ட பதிவுகளுக்கு குறைந்தது {minutes} நிமிட முன்னறிவிப்பு தேவை, வழங்குநர் ஏற்க நேரம் இருக்கும்.",
  "book.schedule.minNoticeGeneric":
    "திட்டமிட்ட பதிவுகளுக்கு முன்னறிவிப்பு தேவை, வழங்குநர் ஏற்க நேரம் இருக்கும்.",
  "book.estimate.title": "உங்கள் மதிப்பீடு",
  "book.estimate.note":
    "இது ஒரு மதிப்பீடு. பரிசோதனைக்குப் பின் வழங்குநர் இறுதி விலையை உறுதி செய்வார்; பயணம், கட்டணங்கள் மற்றும் GST அடங்கும்.",
  "book.estimate.service": "சேவை",
  "book.estimate.distance": "பயணம்",
  "book.estimate.convenience": "வசதிக் கட்டணம்",
  "book.estimate.gst": "GST ({rate}%)",
  "book.estimate.total": "மதிப்பிடப்பட்ட மொத்தம்",
  "book.estimate.providerAvailable": "அருகில் வழங்குநர்கள் உள்ளனர்.",
  "book.estimate.noProvider":
    "இப்போது எந்த வழங்குநரும் ஆன்லைனில் இல்லை. பதிவு செய்த பின் தேடிக்கொண்டே இருப்போம்.",
  "book.estimate.loading": "உங்கள் மதிப்பீட்டைக் கணக்கிடுகிறது…",
  "book.estimate.error": "மதிப்பீட்டைக் கணக்கிட முடியவில்லை.",
  "book.confirm": "பதிவை உறுதி செய்",
  "book.confirmHint":
    "நீங்கள் உறுதி செய்யும் போது சேவையகம் கிடைக்கும் தன்மையையும் விலையையும் மீண்டும் சரிபார்க்கும்.",
  "book.confirmError": "பதிவை உருவாக்க முடியவில்லை.",
  "book.summary": "சுருக்கம்",
  "book.summary.issue": "பிரச்சினை",
  "book.summary.vehicle": "வாகனம்",
  "book.summary.address": "முகவரி",
  "book.summary.when": "எப்போது",
  "book.detail.title": "பதிவு",
  "book.detail.searching": "வழங்குநரைத் தேடுகிறது",
  "book.detail.searchingBody":
    "அருகிலுள்ள வழங்குநர்களுக்கு உங்கள் கோரிக்கையை அனுப்புகிறோம். புதுப்பிக்க கீழே இழுக்கவும்.",
  "book.detail.searchingScheduled": "திட்டமிடப்பட்டது · வழங்குநரைத் தேடுகிறது",
  "book.detail.searchingScheduledBody":
    "இன்னும் எந்த வழங்குநரும் ஏற்கவில்லை. உங்கள் திட்டமிட்ட நேரத்திற்கு சற்று முன் வரை வழங்குநரைத் தேடிக்கொண்டே இருப்போம்; அதற்குள் யாரும் ஏற்காவிட்டால் கோரிக்கை காலாவதியாகும்.",
  "book.detail.assigned": "ஒரு வழங்குநர் உங்கள் கோரிக்கையை ஏற்றுக்கொண்டார்.",
  "book.detail.enRoute": "உங்கள் வழங்குநர் வந்துகொண்டிருக்கிறார்.",
  "book.detail.inProgress": "வேலை நடைபெறுகிறது.",
  "book.detail.paymentPending": "வேலை முடிந்தது. பணம் செலுத்த வேண்டியுள்ளது.",
  "book.detail.completed": "இந்த வேலை முடிந்தது.",
  "book.detail.expired": "வழங்குநர் இல்லாமல் இந்தக் கோரிக்கை காலாவதியானது.",
  "book.detail.provider": "உங்கள் வழங்குநர்",
  "book.detail.timeline": "நேரவரிசை",
  "book.detail.cancel": "பதிவை ரத்து செய்",
  "book.detail.cancelConfirm": "இந்தப் பதிவை ரத்து செய்யவா?",
  "book.detail.cancelBody":
    "வழங்குநர் ஏற்கனவே ஒதுக்கப்பட்டிருந்தால் ரத்து கட்டணம் விதிக்கப்படலாம்.",
  "book.detail.cancelReasonTitle": "ஏன் ரத்து செய்கிறீர்கள்?",
  "book.detail.cancelled": "பதிவு ரத்து செய்யப்பட்டது",
  "book.detail.cancelFee": "ரத்து கட்டணம்: {amount}",
  "book.detail.cancelFeeLine": "ரத்து கட்டணம்",
  "book.detail.subtotal": "துணை மொத்தம்",
  "book.detail.liveUnavailable":
    "இந்த வேலைக்கு வழங்குநரின் நேரடி இயக்கம் கிடைக்கவில்லை.",
  "book.detail.refresh": "புதுப்பி",
  "book.detail.notFound": "இந்தப் பதிவை ஏற்ற முடியவில்லை.",
  "book.detail.noEvents": "இன்னும் புதுப்பிப்புகள் இல்லை.",
  "book.detail.scheduledFor": "{when} அன்று திட்டமிடப்பட்டது",
  "book.detail.total": "மொத்தம்",
  "book.detail.viewOnHome": "முகப்புக்குத் திரும்பு",
  "book.cancelReason.changed_mind": "மனம் மாறிவிட்டது",
  "book.cancelReason.found_other_provider": "வேறு வழங்குநரைக் கண்டேன்",
  "book.cancelReason.provider_too_late": "வழங்குநர் அதிக தாமதம்",
  "book.cancelReason.price_too_high": "விலை அதிகம்",
  "book.cancelReason.emergency": "அவசரம்",
  "book.cancelReason.other": "மற்றவை",

  "payment.title": "பணம் செலுத்துதல்",
  "payment.loading": "உங்கள் பணப்பட்டுவாடா நிலையைச் சரிபார்க்கிறோம்…",
  "payment.verifyError":
    "உங்கள் பணப்பட்டுவாடா நிலையைச் சரிபார்க்க முடியவில்லை",
  "payment.verifyErrorBody":
    "இரண்டு முறை பணம் வசூலிக்கப்படாது. மீண்டும் பணம் செலுத்தும் முன் நிலையைச் சரிபார்க்கவும்.",
  "payment.retry": "மீண்டும் சரிபார்",
  "payment.statusUnknown": "பணப்பட்டுவாடா நிலை கிடைக்கவில்லை",
  "payment.payOnline": "பாதுகாப்பாக ஆன்லைனில் செலுத்துங்கள்",
  "payment.payOnlineBody":
    "Razorpay மூலம் உங்கள் உலாவியில் பணம் செலுத்துவீர்கள். உங்கள் கார்டு அல்லது UPI விவரங்களை ClutchD பார்க்காது.",
  "payment.resume": "பணம் செலுத்துவதைத் தொடர்",
  "payment.resumeBody":
    "உங்கள் ஆன்லைன் பணப்பட்டுவாடா இன்னும் திறந்துள்ளது. பாதுகாப்பான உலாவியில் தொடரவும்.",
  "payment.active": "பணப்பட்டுவாடா நடைபெறுகிறது",
  "payment.cashWaiting": "பணப்பட்டுவாடா ஏற்பாடு செய்யப்பட்டது",
  "payment.cashWaitingBody":
    "உங்கள் வழங்குநர் பணத்தைப் பெற்று உறுதிப்படுத்துவார். இந்தத் திரை தானாகவே புதுப்பிக்கப்படும்.",
  "payment.qrWaiting": "UPI QR உறுதிப்படுத்தலுக்காக காத்திருக்கிறது",
  "payment.qrWaitingBody":
    "ClutchD குழு பகிர்ந்த QR-ஐ ஸ்கேன் செய்து செலுத்துங்கள். நிர்வாகி சரிபார்த்த பிறகு பணம் உறுதிப்படுத்தப்படும்.",
  "payment.paid": "பணம் பெறப்பட்டது",
  "payment.paidBody": "சேவையகம் உங்கள் பணத்தை உறுதிப்படுத்தியது.",
  "payment.reconciliation": "பணத்தை மறுபரிசீலனை செய்ய வேண்டும்",
  "payment.reconciliationBody":
    "இந்தப் பணத்தைச் சரிபார்க்கிறோம். மீண்டும் செலுத்த வேண்டாம். சமீபத்திய நிலையைப் பார்க்க புதுப்பிக்கவும்.",
  "payment.refunded": "பணம் திரும்ப வழங்கப்பட்டது",
  "payment.refundedBody":
    "இந்தப் பணம் திரும்ப வழங்கப்பட்டது. இந்த முயற்சிக்கு மேலும் ஆன்லைன் பணப்பட்டுவாடா கிடைக்காது.",
  "payment.cancelAttempt": "பணப்பட்டுவாடா முயற்சியை ரத்து செய்",
  "payment.cancelAttemptTitle":
    "இந்தப் பணப்பட்டுவாடா முயற்சியை ரத்து செய்யவா?",
  "payment.cancelAttemptBody":
    "இது செலுத்தப்படாத ஆன்லைன் பணப்பட்டுவாடா முயற்சியை மட்டும் ரத்து செய்கிறது. உங்கள் பதிவு ரத்து செய்யப்படாது.",
  "payment.cancelAttemptConfirm": "முயற்சியை ரத்து செய்",
  "payment.receipt.title": "பணப்பட்டுவாடா ரசீது",
  "payment.receipt.reference": "பதிவு எண்",
  "payment.receipt.service": "சேவை",
  "payment.receipt.provider": "வழங்குநர்",
  "payment.receipt.amount": "செலுத்திய தொகை",
  "payment.receipt.method": "பணப்பட்டுவாடா முறை",
  "payment.receipt.capturedAt": "செலுத்திய தேதி",
  "payment.receipt.gatewayRef": "பணப்பட்டுவாடா குறிப்பு",
  "payment.receipt.status": "நிலை",
  "payment.method.razorpay": "Razorpay (ஆன்லைன்)",
  "payment.method.cash": "பணம்",
  "payment.method.qr": "UPI QR",
  "payment.return.title": "உங்கள் பணத்தைச் சரிபார்க்கிறோம்",
  "payment.return.body":
    "ClutchD உடன் உங்கள் பணத்தை உறுதிப்படுத்துகிறோம். காத்திருக்கவும்.",
  "payment.return.retry": "மீண்டும் சரிபார்",
  "payment.return.noneTitle": "மீட்க எதுவும் இல்லை",
  "payment.return.noneBody":
    "இந்தச் சாதனத்தில் நிலுவையில் உள்ள பணப்பட்டுவாடா கிடைக்கவில்லை. சமீபத்திய நிலையைப் பார்க்க உங்கள் பதிவுகளைத் திறக்கவும்.",
  "payment.return.viewBookings": "பதிவுகளைப் பார்",
  "payment.return.errorTitle": "உங்கள் பணத்தைச் சரிபார்க்க முடியவில்லை",
  "payment.return.errorBody":
    "உங்கள் பணப்பட்டுவாடா நிலை இன்னும் உறுதிப்படுத்தப்படுகிறது. சரிபார்ப்பை மீண்டும் முயற்சி செய்யுங்கள்; நிலை தெரியும் வரை மீண்டும் செலுத்த வேண்டாம்.",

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
  "errors.out_of_area": "அந்த இருப்பிடம் எங்கள் தற்போதைய சேவைப் பகுதிக்கு வெளியே உள்ளது.",
  "errors.scheduled_too_soon":
    "அந்த நேரம் மிக விரைவில் உள்ளது. வழங்குநர் ஏற்க நேரம் இருக்க பிறகு ஒரு நேரத்தைத் தேர்ந்தெடுங்கள்.",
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
  "errors.checkout_session_invalid":
    "இந்தப் பணப்பட்டுவாடா இணைப்பு இனி செல்லாது. மீண்டும் பணம் செலுத்தத் தொடங்குங்கள்.",
  "errors.checkout_stale":
    "இந்தப் பணப்பட்டுவாடா அமர்வு காலாவதியானது. மீண்டும் பணம் செலுத்தத் தொடங்குங்கள்.",
  "errors.checkout_unavailable":
    "ஆன்லைன் பணப்பட்டுவாடா இப்போது கிடைக்கவில்லை. சிறிது நேரத்தில் மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.gateway_not_configured":
    "இந்தச் சூழலுக்கு ஆன்லைன் பணப்பட்டுவாடா அமைக்கப்படவில்லை.",
  "errors.invalid_method": "இந்தப் பணப்பட்டுவாடா முறை கிடைக்கவில்லை.",
  "errors.already_paid": "இந்தப் பதிவுக்கு ஏற்கனவே பணம் செலுத்தப்பட்டது.",
  "errors.payment_not_active":
    "இந்தப் பணப்பட்டுவாடா முயற்சி இனி செயலில் இல்லை.",
  "errors.payment_conflict":
    "இந்தப் பணப்பட்டுவாடா மற்றொரு புதுப்பிப்புடன் முரண்படுகிறது. புதுப்பித்து மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.idempotency_closed":
    "இந்தப் பணப்பட்டுவாடா கோரிக்கை ஏற்கனவே முடிந்தது. முடிவைப் பார்க்க புதுப்பிக்கவும்.",
  "errors.idempotency_conflict":
    "இந்தப் பணப்பட்டுவாடா கோரிக்கை இனி பதிவுடன் பொருந்தாது. புதுப்பித்து மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.invalid_idempotency_key":
    "பணப்பட்டுவாடா கோரிக்கை தவறானது. மீண்டும் முயற்சி செய்யுங்கள்.",
  "errors.booking_window_closed":
    "இந்தத் திட்டமிடப்பட்ட பதிவின் ஏற்புக் காலம் முடிந்துவிட்டது.",
  "errors.malformed": "சேவையகம் எதிர்பாராத பதிலை அனுப்பியது.",
  "errors.storage": "இந்த சாதனத்தில் பாதுகாப்பான சேமிப்பு கிடைக்கவில்லை.",
  "errors.missing_api_url": "செயலிக்கு API முகவரி அமைப்பு இல்லை.",
  "errors.generic": "ஏதோ தவறு நடந்தது. மீண்டும் முயற்சி செய்யுங்கள்.",
};
