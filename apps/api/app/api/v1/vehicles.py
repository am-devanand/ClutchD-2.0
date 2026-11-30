from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter
from sqlalchemy import select

from app.api.deps import AuthDep, SessionDep
from app.core.errors import ApiError
from app.models import Vehicle
from app.schemas import VehicleIn, VehicleOut, VehicleUpdate

router = APIRouter(prefix="/vehicles", tags=["vehicles"])


async def _owned_vehicle(db, vehicle_id: UUID, user_id) -> Vehicle:
    vehicle = await db.get(Vehicle, vehicle_id)
    if vehicle is None or str(vehicle.owner_user_id) != str(user_id):
        raise ApiError("vehicle_not_found", "Vehicle not found", status_code=404)
    return vehicle


@router.get("", response_model=list[VehicleOut])
async def list_vehicles(auth: AuthDep, db: SessionDep) -> list[Vehicle]:
    result = await db.execute(
        select(Vehicle)
        .where(Vehicle.owner_user_id == auth.user_id)
        .order_by(Vehicle.created_at.asc())
    )
    return list(result.scalars())


@router.post("", response_model=VehicleOut, status_code=201)
async def add_vehicle(payload: VehicleIn, auth: AuthDep, db: SessionDep) -> Vehicle:
    existing = await db.execute(
        select(Vehicle).where(
            Vehicle.owner_user_id == auth.user_id,
            Vehicle.plate_normalized == payload.plate,
        )
    )
    if existing.scalar_one_or_none() is not None:
        raise ApiError("vehicle_exists", "This plate is already in your garage", status_code=409)
    vehicle = Vehicle(
        owner_user_id=auth.user_id,
        make=payload.make.strip(),
        model=payload.model.strip(),
        year=payload.year,
        fuel_type=payload.fuel_type,
        transmission=payload.transmission,
        colour=payload.colour,
        plate_normalized=payload.plate,
        odometer_km=payload.odometer_km,
        nickname=payload.nickname,
    )
    db.add(vehicle)
    await db.commit()
    await db.refresh(vehicle)
    return vehicle


@router.patch("/{vehicle_id}", response_model=VehicleOut)
async def update_vehicle(
    vehicle_id: UUID, payload: VehicleUpdate, auth: AuthDep, db: SessionDep
) -> Vehicle:
    vehicle = await _owned_vehicle(db, vehicle_id, auth.user_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(vehicle, field, value)
    await db.commit()
    await db.refresh(vehicle)
    return vehicle


@router.delete("/{vehicle_id}", status_code=204)
async def delete_vehicle(vehicle_id: UUID, auth: AuthDep, db: SessionDep) -> None:
    vehicle = await _owned_vehicle(db, vehicle_id, auth.user_id)
    await db.delete(vehicle)
    await db.commit()
