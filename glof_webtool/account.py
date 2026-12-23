"""Google sign-in and the connection to Earth Engine.

Each user works with their own Google account and their own Earth Engine project.
An existing `earthengine authenticate` login on this computer is used as it is.
Otherwise the user signs in from the page; that login only covers Earth Engine and
is kept in the user's home folder, not in the program folder, so that it is never
passed on with a copy of the tool.
"""

import base64
import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import urlencode

# Do not look for a Google Cloud server; without a login this takes 3 seconds.
os.environ.setdefault("NO_GCE_CHECK", "true")

import ee
import google.auth.exceptions
import httplib2
import requests
from google.oauth2.credentials import Credentials

from . import settings

SCOPES = ["https://www.googleapis.com/auth/earthengine"]
TOKEN_FILE = Path.home() / ".config" / "glof-webtool" / "login.json"
SIGNIN_SECONDS = 900
REQUEST_SECONDS = 180

_lock = threading.Lock()     # Earth Engine is connected by one request at a time
_pending = {}                # sign-in that is in progress: state -> details
_connected_to = None         # project that is connected now


class AccountProblem(Exception):
    """Something the user has to solve, with a link that helps."""

    def __init__(self, code, message, link=None):
        super().__init__(message)
        self.code, self.message, self.link = code, message, link


# ---------------------------------------------------------------- sign-in
def signin_url(redirect_uri):
    """Google page on which the user signs in; it leads back to redirect_uri."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(24)
    _pending.clear()
    _pending[state] = (verifier, redirect_uri, time.time())
    return (ee.oauth.get_authorization_url(challenge, SCOPES, redirect_uri)
            + "&" + urlencode({"state": state, "prompt": "consent select_account"}))


def finish_signin(state, code=None, error=None):
    """Exchange the answer of the Google page for a login and store it."""
    verifier, redirect_uri, started = _pending.pop(state or "", (None, None, 0))
    if not verifier or time.time() - started > SIGNIN_SECONDS:
        raise AccountProblem("signin", "This sign-in is no longer valid. Please start it again.")
    if error or not code:
        raise AccountProblem("signin", "The Google sign-in was cancelled.")
    try:
        answer = requests.post(ee.oauth.TOKEN_URI, timeout=30, data={
            "code": code, "client_id": ee.oauth.CLIENT_ID,
            "client_secret": ee.oauth.CLIENT_SECRET, "redirect_uri": redirect_uri,
            "grant_type": "authorization_code", "code_verifier": verifier}).json()
    except (requests.RequestException, ValueError) as problem:
        raise AccountProblem("offline", "Google could not be reached.") from problem
    if SCOPES[0] not in answer.get("scope", "").split() or not answer.get("refresh_token"):
        raise AccountProblem("signin", "Google did not grant access to Earth Engine. Please sign "
                             "in again and leave the Earth Engine box ticked.")
    TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
    temporary = TOKEN_FILE.with_suffix(".tmp")
    temporary.unlink(missing_ok=True)
    # Readable by this user only.
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump({"refresh_token": answer["refresh_token"]}, file)
    os.replace(temporary, TOKEN_FILE)
    disconnect()


def sign_out():
    """Forget the login made in this tool; other Earth Engine logins stay."""
    TOKEN_FILE.unlink(missing_ok=True)
    disconnect()


def _credentials():
    try:
        token = json.loads(TOKEN_FILE.read_text())["refresh_token"]
    except (OSError, ValueError, KeyError):
        try:
            return ee.data.get_persistent_credentials()
        except Exception:
            raise AccountProblem("signin", "Please sign in with Google.") from None
    return Credentials(None, refresh_token=token, token_uri=ee.oauth.TOKEN_URI,
                       client_id=ee.oauth.CLIENT_ID, client_secret=ee.oauth.CLIENT_SECRET,
                       scopes=SCOPES)


# ------------------------------------------------------------- connection
def disconnect():
    global _connected_to
    _connected_to = None


def connect(project=None):
    """Connect to a project (default: the remembered one). Quick if already done."""
    global _connected_to
    with _lock:
        project = project or settings.load().get("project")
        if project and project == _connected_to:
            return project
        credentials = _credentials()
        if not project:
            raise AccountProblem("project", "Please enter your Earth Engine project ID.")
        if not re.fullmatch(r"[a-z0-9.:-]{4,80}", project):
            raise AccountProblem("project", "A project ID has only small letters, digits and "
                                 "hyphens, for example ee-yourname.")
        before, _connected_to = _connected_to, None
        try:
            _initialize(credentials, project)
        except Exception as problem:
            if before:       # a typing error must not break a working connection
                try:
                    _initialize(credentials, before)
                    _connected_to = before
                except Exception:
                    pass
            raise explain(problem, project) from problem
        settings.save(project=project)
        _connected_to = project
        return project


def _initialize(credentials, project):
    ee.Reset()               # otherwise a second project would not be checked
    ee.Initialize(credentials=credentials, project=project)
    ee.data.setDeadline(REQUEST_SECONDS * 1000)
    ee.data.setMaxRetries(2)
    ee.Image(1).getMapId()   # proves that the account may show images


# ------------------------------------------------ error messages that help
def _http_details(exc):
    """Status and ErrorInfo reason of the HttpError behind an EEException."""
    seen = exc
    while seen is not None:
        if hasattr(seen, "resp") and hasattr(seen, "content"):
            try:
                err = json.loads(seen.content)["error"]
                reasons = {d.get("reason") for d in err.get("details", [])}
            except (ValueError, KeyError, TypeError, AttributeError):
                reasons = set()
            return int(seen.resp.status), reasons
        seen = seen.__cause__ or seen.__context__
    return None, set()


def explain(exc, project=None):
    """Turn an error of Google or Earth Engine into an AccountProblem."""
    if isinstance(exc, AccountProblem):
        return exc
    project = project or _connected_to
    text = str(exc)
    low = text.lower()
    status, reasons = _http_details(exc)
    if isinstance(exc, TimeoutError):
        return AccountProblem("slow", "Earth Engine did not answer in time. Try again, or choose "
                              "fewer satellites or years.")
    if isinstance(exc, (google.auth.exceptions.TransportError, httplib2.HttpLib2Error,
                        requests.RequestException, OSError)):
        return AccountProblem("offline", "Earth Engine could not be reached. "
                          "Check the internet connection or proxy.")
    if (isinstance(exc, google.auth.exceptions.RefreshError)
            or "please authorize access" in low or status == 401):
        return AccountProblem("signin", "Please sign in with Google.")
    if "ACCESS_TOKEN_SCOPE_INSUFFICIENT" in reasons or "insufficient authentication scopes" in low:
        return AccountProblem("signin", "The stored sign-in does not cover Earth Engine. Sign in again.")
    if "not found or deleted" in low:
        return AccountProblem("project", f"There is no project '{project}'. Enter the "
                          "project ID, not the project name.",
                          "https://console.cloud.google.com/projectselector2/home/dashboard")
    if "SERVICE_DISABLED" in reasons or "has not been used in project" in low:
        return AccountProblem("project", f"The Earth Engine API is switched off in '{project}'.",
                          "https://console.cloud.google.com/apis/library/"
                          f"earthengine.googleapis.com?project={project}")
    if "not registered" in low or "not signed up" in low:
        return AccountProblem("project", f"'{project}' is not registered for Earth Engine.",
                          f"https://console.cloud.google.com/earth-engine/configuration?project={project}")
    if "USER_PROJECT_DENIED" in reasons or "required permission to use project" in low:
        return AccountProblem("project", f"This Google account may not use '{project}'. Use your "
                          "own project, or ask its owner for the roles Service Usage Consumer and "
                          "Earth Engine Resource Writer.",
                          f"https://console.cloud.google.com/iam-admin/iam?project={project}")
    if status == 429 or "too many" in low or "quota" in low:
        return AccountProblem("quota", "Earth Engine is limiting requests for this project. Try later.")
    return AccountProblem("other", f"Earth Engine: {text}")
