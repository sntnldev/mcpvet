"""A small FastMCP server that passes `mcpvet --strict`.

Each tool has a title (also in annotations), a description that says what it does and when
to use it, a description on every parameter, and the safety hints a client needs: whether
it writes, whether a write destroys anything, and whether it reaches outside systems.

Run it:  pip install "mcp[cli]" httpx && python server.py
Lint it: npx github:sntnldev/mcpvet examples/weather-python/server.py --strict
"""

from typing import Annotated, Literal

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

API = "https://api.weather.gov"

mcp = FastMCP(
    "weather",
    instructions=(
        "Forecasts and severe-weather alerts for places in the United States, from the "
        "National Weather Service. Temperatures are Fahrenheit unless `units` says otherwise."
    ),
)

_saved_places: dict[str, tuple[float, float]] = {}


async def _get(path: str) -> dict:
    async with httpx.AsyncClient(base_url=API, timeout=20) as client:
        response = await client.get(path, headers={"Accept": "application/geo+json"})
        response.raise_for_status()
        return response.json()


@mcp.tool(
    title="Get forecast",
    annotations=ToolAnnotations(title="Get forecast", readOnlyHint=True, openWorldHint=True),
)
async def get_forecast(
    latitude: Annotated[float, Field(description="Latitude in decimal degrees.", ge=-90, le=90)],
    longitude: Annotated[float, Field(description="Longitude in decimal degrees.", ge=-180, le=180)],
    units: Annotated[
        Literal["us", "si"],
        Field(description="`us` for Fahrenheit and mph, `si` for Celsius and km/h."),
    ] = "us",
    periods: Annotated[int, Field(description="How many forecast periods to return.", ge=1, le=14)] = 6,
) -> str:
    """Return the forecast for a point as short named periods ("Tonight", "Friday").

    Use it for questions about upcoming weather at a known location. For warnings that are
    in force right now, use get_alerts.
    """
    point = await _get(f"/points/{latitude},{longitude}")
    forecast = await _get(point["properties"]["forecast"].removeprefix(API) + f"?units={units}")
    lines = [
        f"{p['name']}: {p['temperature']}°{p['temperatureUnit']}, {p['shortForecast']}"
        for p in forecast["properties"]["periods"][:periods]
    ]
    return "\n".join(lines)


@mcp.tool(
    title="Get weather alerts",
    annotations=ToolAnnotations(title="Get weather alerts", readOnlyHint=True, openWorldHint=True),
)
async def get_alerts(
    state: Annotated[
        str,
        Field(description="Two-letter US state code, e.g. CA or NY.", min_length=2, max_length=2),
    ],
) -> str:
    """List the severe-weather alerts in force for a US state, most severe first."""
    data = await _get(f"/alerts/active/area/{state.upper()}")
    alerts = [f"{f['properties']['event']}: {f['properties']['headline']}" for f in data["features"]]
    return "\n".join(alerts) or "No active alerts."


@mcp.tool(
    title="Save place",
    annotations=ToolAnnotations(
        title="Save place",
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def save_place(
    name: Annotated[str, Field(description='Short label to save the place under, e.g. "home".')],
    latitude: Annotated[float, Field(description="Latitude in decimal degrees.", ge=-90, le=90)],
    longitude: Annotated[float, Field(description="Longitude in decimal degrees.", ge=-180, le=180)],
) -> str:
    """Remember a place under a name for this session, replacing any place saved under it before."""
    _saved_places[name] = (latitude, longitude)
    return f"Saved {name}."


if __name__ == "__main__":
    mcp.run()
