-- Tým: ke kterým firmám účtu má člen přístup. Majitel má vždy všechny a tahle nastavení se u něj nečtou.
-- all_companies = 1: všechny firmy včetně těch, které majitel teprve přidá. Výchozí 0 = jen firmy z member_companies.
ALTER TABLE memberships ADD COLUMN all_companies INTEGER NOT NULL DEFAULT 0;

CREATE TABLE member_companies (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, user_id, company_id)
);
CREATE INDEX member_companies_company ON member_companies(company_id);
