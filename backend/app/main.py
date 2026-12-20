"""Minimal FastAPI app. Milestone 1 serves the labeled synthetic fixture only."""

from __future__ import annotations

import os
from datetime import datetime

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt

from .analysis import analyze
from .data_policy import DataPolicyError
from .portfolio import MAX_HOLDINGS, PortfolioInputError, validate_portfolio
from .providers import FixtureProvider

API_VERSION = "0.1.0"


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
    as_of: datetime | None = Field(
        default=None, description="Timezone-aware request time; defaults to the provider's"
    )


def _error(status: int, code: str, message: str, issues: list[dict]) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "issues": issues}})


def create_app(provider=None) -> FastAPI:
    app = FastAPI(title="Portfolio Risk Explorer API", version=API_VERSION)
    app.state.provider = provider or FixtureProvider()
    origins = [o for o in os.environ.get("PRE_CORS_ORIGINS", "http://localhost:3000").split(",") if o]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])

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
        p = app.state.provider
        return {"status": "ok", "api_version": API_VERSION, "provider": p.provider_id, "demo": p.is_demo}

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
            return analyze(app.state.provider, base, scen, req.as_of)
        except PortfolioInputError as e:
            return _error(422, "invalid_portfolio", "The portfolio input is not valid.",
                          [i.as_dict() for i in e.issues])
        except DataPolicyError as e:
            return _error(422, "data_unavailable",
                          "Price data for some holdings cannot support this analysis.",
                          [i.as_dict() for i in e.issues])

    return app


app = create_app()
