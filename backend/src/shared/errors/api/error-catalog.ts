export type ErrorDefinition = {
  readonly status: number;
  readonly message: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export const errorCatalog = {
  invalid_json: {
    status: 400,
    message: 'JSON sadržaj nije ispravan.',
  },

  request_body_too_large: {
    status: 413,
    message: 'Tijelo zahtjeva je preveliko.',
  },

  invalid_request_body: {
    status: 400,
    message: 'Podaci zahtjeva nisu ispravni.',
  },

  invalid_request_params: {
    status: 400,
    message: 'Parametri putanje nisu ispravni.',
  },

  invalid_request_query: {
    status: 400,
    message: 'Parametri upita nisu ispravni.',
  },

  authentication_required: {
    status: 401,
    message: 'Potrebna je prijava.',
    headers: {
      'WWW-Authenticate': 'Bearer',
    },
  },

  invalid_access_token: {
    status: 401,
    message: 'Prijavite se ponovno.',
    headers: {
      'WWW-Authenticate': 'Bearer error="invalid_token"',
    },
  },

  authorization_denied: {
    status: 403,
    message: 'Nemate dopuštenje za ovu radnju.',
  },

  verified_email_required: {
    status: 403,
    message: 'Za korištenje aplikacije potrebna je verificirana email adresa.',
  },

  user_account_inactive: {
    status: 403,
    message: 'Korisnički račun nije aktivan.',
  },

  user_identity_conflict: {
    status: 409,
    message: 'Korisnički račun nije moguće povezati.',
  },

  invalid_grant_expiry: {
    status: 400,
    message: 'Vrijeme isteka dijeljenja mora biti u budućnosti.',
  },

  cannot_share_with_self: {
    status: 400,
    message: 'Datoteku nije moguće podijeliti sa samim sobom.',
  },

  authentication_service_unavailable: {
    status: 503,
    message: 'Usluga za prijavu nije dostupna.',
  },

  entry_not_found: {
    status: 404,
    message: 'Datoteka ili direktorij nisu pronađeni.',
  },

  folder_not_found: {
    status: 404,
    message: 'Direktorij nije pronađen.',
  },

  folder_not_empty: {
    status: 409,
    message: 'Direktorij nije moguće obrisati jer nije prazan.',
  },
  folder_delete_too_many_entries: {
    status: 409,
    message:
      'Direktorij sadrži previše stavki za brisanje odjednom. Obriši dio sadržaja i pokušaj ponovno.',
  },

  folder_path_conflict: {
    status: 409,
    message: 'Na odabranoj putanji već postoji datoteka s istim nazivom.',
  },

  folder_depth_limit_exceeded: {
    status: 400,
    message: 'Stablo direktorija prelazi maksimalnu dopuštenu dubinu.',
  },

  folder_download_not_found: {
    status: 404,
    message: 'Za dani direktorij nije traženo preuzimanje.',
  },

  folder_download_too_many_files: {
    status: 413,
    message: 'Direktorij sadrži previše datoteka za preuzimanje u jednoj ZIP arhivi.',
  },

  folder_download_too_large: {
    status: 413,
    message: 'Ukupna veličina datoteka u direktoriju prelazi dopuštenu veličinu ZIP arhive.',
  },

  file_not_found: {
    status: 404,
    message: 'Datoteka nije pronađena.',
  },

  file_share_not_found: {
    status: 404,
    message: 'Ne postoji dijeljeni sadržaj za ažuriranje.',
  },

  move_would_create_cycle: {
    status: 409,
    message: 'Direktorij nije moguće premjestiti u samog sebe ili neki od njegovih poddirektorija.',
  },

  duplicate_entry_name: {
    status: 409,
    message: 'Stavka s tim nazivom već postoji u ovom direktoriju.',
  },

  invalid_cursor: {
    status: 400,
    message: 'Kursor za nastavak popisa nije ispravan.',
  },

  upload_not_found: {
    status: 404,
    message: 'Prijenos nije pronađen.',
  },

  upload_object_missing: {
    status: 409,
    message: 'Prenesena datoteka nije pronađena u spremištu.',
  },

  upload_expired: {
    status: 409,
    message: 'Vrijeme za dovršavanje prijenosa je isteklo.',
  },

  upload_aborted: {
    status: 409,
    message: 'Prijenos je otkazan.',
  },

  upload_already_completed: {
    status: 409,
    message: 'Prijenos je već dovršen.',
  },

  upload_mode_mismatch: {
    status: 409,
    message: 'Ova operacija podržana je samo za višedijelne prijenose.',
  },

  upload_parts_invalid: {
    status: 409,
    message: 'Dijelovi prenesene datoteke nisu ispravni ili se ne podudaraju sa spremištem.',
  },

  upload_checksum_missing: {
    status: 409,
    message: 'Spremište nije vratilo podatke za provjeru integriteta datoteke.',
  },

  upload_checksum_mismatch: {
    status: 409,
    message: 'Provjera integriteta datoteke nije uspjela.',
  },

  upload_size_mismatch: {
    status: 409,
    message: 'Veličina prenesene datoteke ne odgovara očekivanoj veličini.',
  },

  upload_content_type_mismatch: {
    status: 409,
    message: 'Tip prenesene datoteke ne odgovara očekivanom.',
  },

  replacement_conflict: {
    status: 409,
    message: 'Sadržaj datoteke u međuvremenu je promijenjen. Pokušajte ponovno.',
  },

  storage_quota_exceeded: {
    status: 413,
    message: 'Premašili ste dopuštenu kvotu pohrane.',
  },

  upload_pending_limit_exceeded: {
    status: 429,
    message:
      'Dosegnuli ste najveći dopušteni broj aktivnih prijenosa. Dovršite ili otkažite postojeće prijenose.',
  },

  storage_unavailable: {
    status: 503,
    message: 'Spremište datoteka nije dostupno.',
  },

  service_unavailable: {
    status: 503,
    message: 'Usluga je privremeno nedostupna. Pokušajte ponovno kasnije.',
  },

  route_not_found: {
    status: 404,
    message: 'Tražena ruta ne postoji.',
  },

  rate_limit_exceeded: {
    status: 429,
    message: 'Poslali ste previše zahtjeva. Pokušajte ponovno kasnije.',
  },

  internal_server_error: {
    status: 500,
    message: 'Dogodila se neočekivana pogreška.',
  },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof errorCatalog;

export function getErrorDefinition(code: ErrorCode): ErrorDefinition {
  return errorCatalog[code];
}
