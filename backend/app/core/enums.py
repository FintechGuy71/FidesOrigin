"""String values for storage, qualified member names for existing log output."""

from enum import Enum, StrEnum


class NamedStrEnum(StrEnum):
    __str__ = Enum.__str__

    def __format__(self, format_spec: str) -> str:
        return format(str(self), format_spec)
