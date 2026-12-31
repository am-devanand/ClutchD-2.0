"""Import every model so ``Base.metadata`` is complete for Alembic/tests."""

from app.models.booking import Booking, BookingEvent, BookingOffer
from app.models.misc import (
    AuditLog,
    DeploymentIdentity,
    DeviceToken,
    Notification,
    OutboxEvent,
    Payment,
    PaymentCheckoutSession,
    PaymentWebhookEvent,
    Review,
)
from app.models.provider import (
    KycGrandfatherSnapshot,
    PhysicalGarageDetails,
    Provider,
    ProviderExpertise,
    ProviderKYCDocument,
    ProviderMember,
    ProviderService,
    VirtualGarageDetails,
)
from app.models.user import AuthSession, PasswordResetToken, RoleAssignment, User
from app.models.vehicle import Vehicle

__all__ = [
    "AuditLog",
    "AuthSession",
    "Booking",
    "BookingEvent",
    "BookingOffer",
    "DeploymentIdentity",
    "DeviceToken",
    "KycGrandfatherSnapshot",
    "Notification",
    "OutboxEvent",
    "PasswordResetToken",
    "Payment",
    "PaymentCheckoutSession",
    "PaymentWebhookEvent",
    "PhysicalGarageDetails",
    "Provider",
    "ProviderExpertise",
    "ProviderKYCDocument",
    "ProviderMember",
    "ProviderService",
    "Review",
    "RoleAssignment",
    "User",
    "Vehicle",
    "VirtualGarageDetails",
]
