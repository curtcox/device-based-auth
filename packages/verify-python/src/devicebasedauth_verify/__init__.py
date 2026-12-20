"""
devicebasedauth-verify: read and verify devicebasedauth.org device credentials, DPoP proofs and
status lists, and evaluate their grants. A port of the JavaScript reference library
(packages/verify) that passes the same conformance vectors (spec/vectors/).
"""
from .credential import (ACCESS_TYP, CLOCK_SKEW, CONFIRMATION_TYP, CONNECTOR_TYP, CREDENTIAL_TYP, DEFAULT_ISSUER, PROOF_MAX_AGE,
                         PROOF_TYP, STATUS_LIST_TYP, ReplayCache, VerificationError, create_proof, htu,
                         inspect_credential, validate_credential_payload, verify_confirmation, verify_credential,
                         verify_proof)
from .grants import (DAYS, GATE_KINDS, GATE_LIMITS, LIMITS, STEP_UP_GATES, USE_PERIODS, VOCABULARY_VERSION, VOCABULARY_VERSIONS,
                     action_matches, distance_meters, evaluate_grant, evaluate_grants, grant_gates, grants_need_version2, in_window,
                     local_time, period_seconds, resource_matches, valid_time_zone, validate_grant, validate_grants)
from .ip import ip_in_cidr, parse_cidr, parse_ip, same_ip
from .net import ADDRESS_LIST_ID, NET_LIMITS, describe_net, valid_host_name, validate_net
from .issuer import issuer_signer, jwks_for, sign_access_token, sign_connector_token, sign_credential, sign_status_list
from .jose import (b64u, decode_jws, export_public_jwk, generate_key_pair, import_private_key, import_public_key,
                   jwk_thumbprint, public_jwk, sha256_b64u, sign_jws, unb64u, unb64u_json, verify_jws)
from .standard_webhooks import (STANDARD_WEBHOOK_TOLERANCE_S, new_webhook_secret, sign_standard_webhook,
                                verify_standard_webhook)
from .provenance import (PROVENANCE_ASSERTED_BY, PROVENANCE_KINDS, PROVENANCE_TYP, provenance_made_with,
                         validate_provenance_payload, verify_provenance)
from .web_bot_auth import (KNOWN_AGENTS, WEB_BOT_AUTH_DIRECTORY_PATH, WEB_BOT_AUTH_MAX_VALIDITY_S, WEB_BOT_AUTH_SKEW_S,
                           WEB_BOT_AUTH_TAG, ed25519_thumbprint, verify_web_bot_auth)
from .subjects import SUBJECT_PROVIDERS, requested_subjects, subject_claims
from .site_events import (SITE_EVENT_TYP, SITE_EVENT_MAX_AGE, SITE_EVENT_MAX_LENGTH, SITE_EVENT_TYPES,
                          validate_site_event_payload, verify_site_event)
from .address_lists import (ADDRESS_LIST_DEFAULTS, ADDRESS_LIST_TYP, AddressListResolver, create_address_list_resolver,
                            grant_address_lists, verify_address_list)
from .dns import DNS_DEFAULTS, DohResolver, create_doh_resolver, grant_dns_names
from .rtt import RTT_NONCE_MAX_AGE_MS, RTT_NONCE_PREFIX, RttChallenger, create_rtt_challenger, rtt_challenge_needed
from .peer import PEER_MAX_LENGTH, PEER_TYP, Peer, create_peer_proof, create_server_proof, verify_peer_proof, verify_server_proof
from .roles import ROLE_ID, ROLE_MAX_MEMBERS, ROLE_TYP, RoleResolver, role_errors
from .message import (MESSAGE_MAX_LENGTH, MESSAGE_MAX_LIFE, MESSAGE_REPLAY_TTL, MESSAGE_TYP, create_message, is_addressee,
                      verify_message)
from .statement import STATEMENT_MAX_AGE, STATEMENT_MAX_LENGTH, STATEMENT_TYP, create_statement, verify_statement
from .status_list import decode_status_list, encode_status_list, get_bit, inflate, set_bit
from .verifier import (FetchResponse, Request, Verifier, create_verifier, credential_from_request, default_fetch,
                       is_workload, network_location)

__version__ = "0.1.0"

__all__ = [
    "ADDRESS_LIST_DEFAULTS", "ADDRESS_LIST_TYP", "AddressListResolver", "create_address_list_resolver", "grant_address_lists",
    "verify_address_list", "DNS_DEFAULTS", "DohResolver", "create_doh_resolver", "grant_dns_names",
    "RTT_NONCE_MAX_AGE_MS", "RTT_NONCE_PREFIX", "RttChallenger", "create_rtt_challenger", "rtt_challenge_needed",
    "SITE_EVENT_TYP", "SITE_EVENT_MAX_AGE", "SITE_EVENT_MAX_LENGTH", "SITE_EVENT_TYPES",
    "validate_site_event_payload", "verify_site_event",
    "SUBJECT_PROVIDERS",
    "requested_subjects",
    "subject_claims",
    "ACCESS_TYP",
    "CLOCK_SKEW",
    "CONFIRMATION_TYP",
    "CONNECTOR_TYP",
    "GATE_KINDS",
    "GATE_LIMITS",
    "STEP_UP_GATES",
    "grant_gates",
    "verify_confirmation",
    "PEER_MAX_LENGTH", "PEER_TYP", "Peer", "create_peer_proof", "create_server_proof", "verify_peer_proof", "verify_server_proof",
    "ROLE_ID", "ROLE_MAX_MEMBERS", "ROLE_TYP", "RoleResolver", "role_errors",
    "MESSAGE_MAX_LENGTH", "MESSAGE_MAX_LIFE", "MESSAGE_REPLAY_TTL", "MESSAGE_TYP", "create_message", "is_addressee", "verify_message",
    "STATEMENT_MAX_AGE", "STATEMENT_MAX_LENGTH", "STATEMENT_TYP", "create_statement", "verify_statement",
    "CREDENTIAL_TYP",
    "DAYS",
    "DEFAULT_ISSUER",
    "FetchResponse",
    "LIMITS",
    "PROOF_MAX_AGE",
    "PROOF_TYP",
    "ReplayCache",
    "Request",
    "STATUS_LIST_TYP",
    "USE_PERIODS",
    "VOCABULARY_VERSION",
    "VerificationError",
    "Verifier",
    "action_matches",
    "b64u",
    "create_proof",
    "create_verifier",
    "is_workload",
    "credential_from_request",
    "decode_jws",
    "decode_status_list",
    "default_fetch",
    "distance_meters",
    "encode_status_list",
    "evaluate_grant",
    "evaluate_grants",
    "export_public_jwk",
    "generate_key_pair",
    "get_bit",
    "htu",
    "import_private_key",
    "import_public_key",
    "in_window",
    "inflate",
    "inspect_credential",
    "ip_in_cidr",
    "issuer_signer",
    "jwk_thumbprint",
    "jwks_for",
    "local_time",
    "network_location",
    "parse_cidr",
    "parse_ip",
    "period_seconds",
    "public_jwk",
    "resource_matches",
    "set_bit",
    "sha256_b64u",
    "sign_access_token",
    "sign_connector_token",
    "sign_credential",
    "sign_jws",
    "sign_status_list",
    "unb64u",
    "unb64u_json",
    "valid_time_zone",
    "validate_credential_payload",
    "validate_grant",
    "validate_grants",
    "verify_credential",
    "verify_jws",
    "verify_proof",
    "ADDRESS_LIST_ID",
    "NET_LIMITS",
    "VOCABULARY_VERSIONS",
    "describe_net",
    "grants_need_version2",
    "same_ip",
    "valid_host_name",
    "validate_net",
    "STANDARD_WEBHOOK_TOLERANCE_S",
    "new_webhook_secret",
    "sign_standard_webhook",
    "verify_standard_webhook",
    "KNOWN_AGENTS",
    "WEB_BOT_AUTH_DIRECTORY_PATH",
    "WEB_BOT_AUTH_MAX_VALIDITY_S",
    "WEB_BOT_AUTH_SKEW_S",
    "WEB_BOT_AUTH_TAG",
    "ed25519_thumbprint",
    "verify_web_bot_auth",
    "PROVENANCE_ASSERTED_BY",
    "PROVENANCE_KINDS",
    "PROVENANCE_TYP",
    "provenance_made_with",
    "validate_provenance_payload",
    "verify_provenance",
]
