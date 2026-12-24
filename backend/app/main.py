"""FastAPI app: market data via yfinance by default, labeled demo fixture on request.

``PRE_PROVIDER=fixture`` makes the demo fixture the default source (offline use).
A request can also ask for ``"source": "demo"`` explicitly.
"""

from __future__ import annotations

import os
from datetime import datetime
from typing import Literal

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt

from .analysis import analyze, check_symbol
from .data_policy import DataPolicyError
from .portfolio import (
    MAX_HOLDINGS,
    TICKER_PATTERN,
    PortfolioInputError,
    normalize_ticker,
    validate_portfolio,
)
from .providers import FixtureProvider, ProviderUnavailableError
from .yahoo import YFinanceProvider

API_VERSION = "0.3.0"
Source = Literal["market", "demo"]


class Holding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str = Field(min_length=1, max_length=20)
    # Strict: JSON true/false or "0.5" strings are rejected, not coerced to numbers.
    weight: StrictFloat | StrictInt = Field(description="Fraction of the portfolio, e.g. 0.25 for 25%")


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid")
    holdings: list[Holding] = Field(min_length=1, max_length=MAX_HOLDINGS)


class AnalyzeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    holdings: list[Holding] = Field(min_length=1, max_length=MAX_HOLDINGS)
    scenario: Scenario | None = None
    model: str = "historical-sample-252"
    source: Source | None = Field(
        default=None, description="'market' (yfinance) or 'demo' (synthetic fixture); default per server"
    )
    as_of: datetime | None = Field(
        default=None, description="Timezone-aware request time; defaults to the provider's"
    )


def _error(status: int, code: str, message: str, issues: list[dict]) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "issues": issues}})


def _provider_error(e: ProviderUnavailableError) -> JSONResponse:
    # One HTTP status for the response; each issue keeps its own symbol's cause.
    status = 429 if e.code == "rate_limited" else 503
    return _error(status, e.code, e.message, [f.as_dict() for f in e.failures])


def create_app(provider=None, demo_provider=None) -> FastAPI:
    """``provider`` serves source='market'; ``demo_provider`` serves source='demo'.

    With no arguments the market source is yfinance unless PRE_PROVIDER=fixture.
    """
    app = FastAPI(title="Portfolio Risk Explorer API", version=API_VERSION)
    demo = demo_provider or FixtureProvider()
    if provider is None:
        provider = demo if os.environ.get("PRE_PROVIDER", "yfinance") == "fixture" else YFinanceProvider()
    app.state.providers = {"market": provider, "demo": demo}
    app.state.default_source = "demo" if provider is demo else "market"
    origins = [o for o in os.environ.get("PRE_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])

    def pick(source: str | None):
        return app.state.providers[source or app.state.default_source]

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError):
        issues = [
            {
                "symbol": None,
                "code": "invalid_request",
                "reason": f"{'.'.join(map(str, e['loc']))}: {e['msg']}",
                "remediation": "Correct this field and send the request again.",
            }
            for e in exc.errors()
        ]
        return _error(422, "invalid_request", "The request body is not valid.", issues)

    @app.get("/api/health")
    def health():
        p = pick(None)
        return {
            "status": "ok",
            "api_version": API_VERSION,
            "provider": p.provider_id,
            "demo": p.is_demo,
            "default_source": app.state.default_source,
            "sources": {k: {"provider": v.provider_id, "demo": v.is_demo, "label": v.data_label}
                        for k, v in app.state.providers.items()},
        }

    @app.get("/api/securities/lookup")
    def lookup(
        symbol: str = Query(min_length=1, max_length=20),
        source: Source | None = None,
        as_of: datetime | None = Query(
            default=None, description="Timezone-aware analysis time to check against; defaults to the provider's"
        ),
    ):
        if as_of is not None and as_of.tzinfo is None:
            return _error(422, "invalid_request", "as_of must include a timezone offset.",
                          [{"symbol": None, "code": "invalid_request", "reason": "as_of has no timezone offset.",
                            "remediation": "Send as_of with an offset, e.g. 2026-12-18T18:00:00-05:00."}])
        sym = normalize_ticker(symbol)
        if not TICKER_PATTERN.match(sym):
            return _error(422, "invalid_symbol", f"'{symbol}' is not a valid ticker symbol.",
                          [{"symbol": symbol, "code": "invalid_symbol",
                            "reason": f"'{symbol}' is not a valid ticker symbol.",
                            "remediation": "Enter a US ticker symbol such as SPY or BRK-B."}])
        try:
            return check_symbol(pick(source), sym, as_of)
        except PortfolioInputError as e:
            return _error(422, "invalid_portfolio", "The portfolio input is not valid.",
                          [i.as_dict() for i in e.issues])
        except ProviderUnavailableError as e:
            return _provider_error(e)

    @app.post("/api/portfolio/analyze")
    def analyze_endpoint(req: AnalyzeRequest):
        if req.model != "historical-sample-252":
            return _error(422, "unsupported_model", f"Model '{req.model}' is not available.",
                          [{"symbol": None, "code": "unsupported_model", "reason": f"Model '{req.model}' is not available.",
                            "remediation": "Use model historical-sample-252."}])
        if req.as_of is not None and req.as_of.tzinfo is None:
            return _error(422, "invalid_request", "as_of must include a timezone offset.",
                          [{"symbol": None, "code": "invalid_request", "reason": "as_of has no timezone offset.",
                            "remediation": "Send as_of with an offset, e.g. 2026-12-18T18:00:00-05:00."}])
        try:
            base = validate_portfolio([(h.ticker, h.weight) for h in req.holdings])
            scen = (
                validate_portfolio([(h.ticker, h.weight) for h in req.scenario.holdings])
                if req.scenario
                else None
            )
            return analyze(pick(req.source), base, scen, req.as_of)
        except PortfolioInputError as e:
            return _error(422, "invalid_portfolio", "The portfolio input is not valid.",
                          [i.as_dict() for i in e.issues])
        except DataPolicyError as e:
            return _error(422, "data_unavailable",
                          "Price data for some holdings cannot support this analysis.",
                          [i.as_dict() for i in e.issues])
        except ProviderUnavailableError as e:
            return _provider_error(e)

    return app


app = create_app()
