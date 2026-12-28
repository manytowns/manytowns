import { pathToFileURL } from "node:url";
import { Pool, type PoolClient } from "pg";
import { databaseUrl, environmentValue } from "./env.ts";

const ROLE_LOCK_KEY = 0x44524f4c;
const SAFE_SECRET = /^[A-Za-z0-9_-]{32,256}$/u;
const SAFE_ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/u;

export interface RuntimeRoleDefinition {
  login: string;
  group: string;
}

interface RuntimeRole extends RuntimeRoleDefinition {
  passwordEnvironment: "PLATFORM_API_DB_PASSWORD";
}

interface RoleMembership {
  roleName: string;
  adminOption: boolean;
  inheritOption: boolean;
  setOption: boolean;
}

const RUNTIME_ROLES: readonly RuntimeRole[] = [
  {
    login: "manytowns_api_login",
    group: "manytowns_api_runtime",
    passwordEnvironment: "PLATFORM_API_DB_PASSWORD",
  },
];

function assertSafeRole(role: RuntimeRoleDefinition): void {
  for (const name of [role.login, role.group]) {
    if (!SAFE_ROLE_NAME.test(name)) {
      throw new Error(`unsafe database role identifier: ${name}`);
    }
  }
  if (role.login === role.group) {
    throw new Error("runtime login and privilege group must be distinct");
  }
}

function secret(name: RuntimeRole["passwordEnvironment"]): string {
  const value = environmentValue(name);
  if (!value || !SAFE_SECRET.test(value) || value === "CHANGEME") {
    throw new Error(`${name} must be a strong URL-safe database secret`);
  }
  return value;
}

async function exactRole(
  client: PoolClient,
  name: string,
  expectedLogin: boolean,
): Promise<boolean> {
  const result = await client.query<{
    rolcanlogin: boolean;
    rolinherit: boolean;
    rolsuper: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
    rolreplication: boolean;
    rolbypassrls: boolean;
  }>(
    `select rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole,
            rolreplication, rolbypassrls
       from pg_catalog.pg_roles
      where rolname = $1`,
    [name],
  );
  if (result.rowCount === 0) return false;
  if (result.rowCount !== 1) throw new Error("database role inventory is ambiguous");
  const role = result.rows[0];
  if (!role) throw new Error("database role inventory changed during validation");
  if (
    role.rolcanlogin !== expectedLogin ||
    role.rolinherit !== expectedLogin ||
    role.rolsuper ||
    role.rolcreatedb ||
    role.rolcreaterole ||
    role.rolreplication ||
    role.rolbypassrls
  ) {
    throw new Error(`database role ${name} has unsafe attributes`);
  }
  return true;
}

async function roleMemberships(client: PoolClient, member: string): Promise<RoleMembership[]> {
  const result = await client.query<RoleMembership>(
    `select parent.rolname as "roleName",
            membership.admin_option as "adminOption",
            membership.inherit_option as "inheritOption",
            membership.set_option as "setOption"
       from pg_catalog.pg_auth_members membership
       join pg_catalog.pg_roles parent on parent.oid = membership.roleid
       join pg_catalog.pg_roles child on child.oid = membership.member
      where child.rolname = $1
      order by parent.rolname, membership.grantor`,
    [member],
  );
  return result.rows;
}

async function roleMembers(client: PoolClient, role: string): Promise<string[]> {
  const result = await client.query<{ member_name: string }>(
    `select child.rolname as member_name
       from pg_catalog.pg_auth_members membership
       join pg_catalog.pg_roles parent on parent.oid = membership.roleid
       join pg_catalog.pg_roles child on child.oid = membership.member
      where parent.rolname = $1
      order by child.rolname`,
    [role],
  );
  return result.rows.map((row) => row.member_name);
}

async function assertOwnsNothing(client: PoolClient, role: string): Promise<void> {
  const result = await client.query<{ owned_count: string }>(
    `select (
       (select count(*) from pg_catalog.pg_database where datdba = target.oid) +
       (select count(*) from pg_catalog.pg_namespace where nspowner = target.oid) +
       (select count(*) from pg_catalog.pg_class where relowner = target.oid) +
       (select count(*) from pg_catalog.pg_proc where proowner = target.oid)
     )::text as owned_count
       from pg_catalog.pg_roles target
      where target.rolname = $1`,
    [role],
  );
  if (result.rowCount !== 1 || result.rows[0]?.owned_count !== "0") {
    throw new Error(`database role ${role} unexpectedly owns database objects`);
  }
}

async function assertRuntimeConnectionLimit(client: PoolClient, role: string): Promise<void> {
  const result = await client.query<{ connectionLimit: number }>(
    `select rolconnlimit as "connectionLimit"
       from pg_catalog.pg_roles
      where rolname = $1`,
    [role],
  );
  if (result.rowCount !== 1 || result.rows[0]?.connectionLimit !== 32) {
    throw new Error(`database role ${role} has an unsafe connection limit`);
  }
}

async function directPrivilegeRevocations(
  client: PoolClient,
  role: string,
): Promise<string[]> {
  const result = await client.query<{ statement: string }>(
    `select distinct revocation.statement
       from (
         select format(
                  'REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I',
                  database.datname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_database database on true
           cross join lateral aclexplode(database.datacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES ON SCHEMA %I FROM %I',
                  namespace.nspname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_namespace namespace on true
           cross join lateral aclexplode(namespace.nspacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I',
                  namespace.nspname,
                  relation.relname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_class relation on relation.relkind in ('r', 'p', 'v', 'm', 'f')
           join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
           cross join lateral aclexplode(relation.relacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES (%I) ON TABLE %I.%I FROM %I',
                  attribute.attname,
                  namespace.nspname,
                  relation.relname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_attribute attribute on attribute.attnum > 0
                                                  and not attribute.attisdropped
           join pg_catalog.pg_class relation on relation.oid = attribute.attrelid
                                             and relation.relkind in ('r', 'p', 'v', 'm', 'f')
           join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
           cross join lateral aclexplode(attribute.attacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES ON SEQUENCE %I.%I FROM %I',
                  namespace.nspname,
                  sequence.relname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_class sequence on sequence.relkind = 'S'
           join pg_catalog.pg_namespace namespace on namespace.oid = sequence.relnamespace
           cross join lateral aclexplode(sequence.relacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES ON ROUTINE %I.%I(%s) FROM %I',
                  namespace.nspname,
                  procedure.proname,
                  pg_get_function_identity_arguments(procedure.oid),
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_proc procedure on true
           join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
           cross join lateral aclexplode(procedure.proacl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
         union all
         select format(
                  'REVOKE ALL PRIVILEGES ON PARAMETER %I FROM %I',
                  parameter.parname,
                  target.rolname
                ) as statement
           from pg_catalog.pg_roles target
           join pg_catalog.pg_parameter_acl parameter on true
           cross join lateral aclexplode(parameter.paracl) privilege
          where target.rolname = $1
            and privilege.grantee = target.oid
       ) revocation
      order by revocation.statement`,
    [role],
  );
  return result.rows.map(({ statement }) => statement);
}

async function defaultPrivilegeRevocations(
  client: PoolClient,
  role: string,
): Promise<string[]> {
  const result = await client.query<{ statement: string }>(
    `select distinct format(
              'ALTER DEFAULT PRIVILEGES FOR ROLE %I%s REVOKE ALL PRIVILEGES ON %s FROM %I',
              owner.rolname,
              case
                when namespace.oid is null then ''
                else format(' IN SCHEMA %I', namespace.nspname)
              end,
              case default_acl.defaclobjtype
                when 'r' then 'TABLES'
                when 'S' then 'SEQUENCES'
                when 'f' then 'FUNCTIONS'
                when 'T' then 'TYPES'
                when 'n' then 'SCHEMAS'
              end,
              target.rolname
            ) as statement
       from pg_catalog.pg_roles target
       join pg_catalog.pg_default_acl default_acl on true
       join pg_catalog.pg_roles owner on owner.oid = default_acl.defaclrole
       left join pg_catalog.pg_namespace namespace on namespace.oid = default_acl.defaclnamespace
       cross join lateral aclexplode(default_acl.defaclacl) privilege
      where target.rolname = $1
        and default_acl.defaclobjtype in ('r', 'S', 'f', 'T', 'n')
        and privilege.grantee = target.oid
      order by statement`,
    [role],
  );
  return result.rows.map(({ statement }) => statement);
}

async function revokeDirectPrivileges(client: PoolClient, role: string): Promise<void> {
  for (const statement of await defaultPrivilegeRevocations(client, role)) {
    await client.query(statement);
  }
  for (const statement of await directPrivilegeRevocations(client, role)) {
    await client.query(statement);
  }
  if (
    (await defaultPrivilegeRevocations(client, role)).length !== 0 ||
    (await directPrivilegeRevocations(client, role)).length !== 0
  ) {
    throw new Error(`database role ${role} retains a direct or default object privilege`);
  }
}

async function clearRoleSettings(client: PoolClient, role: string): Promise<void> {
  const result = await client.query<{ statement: string }>(
    `select format(
              'ALTER ROLE %I IN DATABASE %I RESET ALL',
              target.rolname,
              database.datname
            ) as statement
       from pg_catalog.pg_roles target
       join pg_catalog.pg_db_role_setting setting on setting.setrole = target.oid
                                                  and setting.setdatabase <> 0
       join pg_catalog.pg_database database on database.oid = setting.setdatabase
      where target.rolname = $1
      order by database.datname`,
    [role],
  );
  for (const { statement } of result.rows) {
    await client.query(statement);
  }
  await client.query(`alter role ${role} reset all`);
}

async function assertExactRoleSettings(client: PoolClient, role: string): Promise<void> {
  const result = await client.query<{ databaseName: string | null; setting: string }>(
    `select database.datname as "databaseName", setting_value.setting
       from pg_catalog.pg_roles target
       join pg_catalog.pg_db_role_setting role_setting on role_setting.setrole = target.oid
       left join pg_catalog.pg_database database on database.oid = role_setting.setdatabase
       cross join lateral unnest(role_setting.setconfig) setting_value(setting)
      where target.rolname = $1
      order by database.datname nulls first, setting_value.setting`,
    [role],
  );
  if (
    result.rows.length !== 1 ||
    result.rows[0]?.databaseName !== null ||
    result.rows[0]?.setting !== "search_path=public, pg_catalog"
  ) {
    throw new Error(`database role ${role} has unexpected persistent settings`);
  }
}

async function passwordLiteral(client: PoolClient, password: string): Promise<string> {
  const result = await client.query<{ literal: string }>("select format('%L', $1::text) literal", [
    password,
  ]);
  const literal = result.rows[0]?.literal;
  if (typeof literal !== "string" || literal.length < password.length + 2) {
    throw new Error("database did not produce a password literal");
  }
  return literal;
}

export async function configureRuntimeRole(
  client: PoolClient,
  role: RuntimeRoleDefinition,
  password: string,
): Promise<void> {
  assertSafeRole(role);
  await exactRole(client, role.group, false).then((exists) => {
    if (!exists) throw new Error(`migration-owned database role ${role.group} is missing`);
  });
  if ((await roleMemberships(client, role.group)).length !== 0) {
    throw new Error(`database role ${role.group} has an unexpected parent membership`);
  }
  const groupMembers = await roleMembers(client, role.group);
  if (groupMembers.some((member) => member !== role.login)) {
    throw new Error(`database role ${role.group} has an unexpected member`);
  }
  await assertOwnsNothing(client, role.group);
  const exists = await exactRole(client, role.login, true);
  if (!exists) {
    await client.query(
      `do $create_runtime_login$
       begin
         create role ${role.login} login inherit nosuperuser nocreatedb nocreaterole
           noreplication nobypassrls connection limit 32;
       exception when duplicate_object then
         null;
       end
       $create_runtime_login$`,
    );
    if (!(await exactRole(client, role.login, true))) {
      throw new Error(`database role ${role.login} was not created`);
    }
  }
  if ((await roleMembers(client, role.login)).length !== 0) {
    throw new Error(`database role ${role.login} has an unexpected member`);
  }
  await client.query(`alter role ${role.login} connection limit 32`);
  await assertRuntimeConnectionLimit(client, role.login);
  const literal = await passwordLiteral(client, password);
  await client.query(`alter role ${role.login} password ${literal}`);
  await assertOwnsNothing(client, role.login);
  await revokeDirectPrivileges(client, role.login);
  await client.query(
    `revoke all privileges on parameter session_replication_role from ${role.group}`,
  );
  await clearRoleSettings(client, role.login);
  const memberships = await roleMemberships(client, role.login);
  if (memberships.some((membership) => membership.roleName !== role.group)) {
    throw new Error(`database role ${role.login} has an unexpected membership`);
  }
  if (memberships.length !== 0) {
    await client.query(`revoke ${role.group} from ${role.login}`);
  }
  await client.query(
    `grant ${role.group} to ${role.login}
       with admin false, inherit true, set false`,
  );
  const exactMemberships = await roleMemberships(client, role.login);
  if (
    exactMemberships.length !== 1 ||
    exactMemberships[0]?.roleName !== role.group ||
    exactMemberships[0]?.adminOption !== false ||
    exactMemberships[0]?.inheritOption !== true ||
    exactMemberships[0]?.setOption !== false
  ) {
    throw new Error(`database role ${role.login} has unsafe membership options`);
  }
  await client.query(`alter role ${role.login} set search_path = public, pg_catalog`);
  await assertExactRoleSettings(client, role.login);
}

function runtimeDatabaseUrl(ownerUrl: string, role: RuntimeRole, password: string): string {
  const parsed = new URL(ownerUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use PostgreSQL");
  }
  parsed.username = role.login;
  parsed.password = password;
  return parsed.toString();
}

async function verifyRuntimeLogin(
  ownerUrl: string,
  role: RuntimeRole,
  password: string,
): Promise<void> {
  const pool = new Pool({ connectionString: runtimeDatabaseUrl(ownerUrl, role, password), max: 1 });
  try {
    const result = await pool.query<{
      session_user: string;
      current_user: string;
      member: boolean;
      inherited: boolean;
      can_set_role: boolean;
      search_path: string;
      replication_role: string;
    }>(
      `select session_user, current_user,
              pg_has_role(current_user, $1, 'member') as member,
              pg_has_role(current_user, $1, 'usage') as inherited,
              pg_has_role(current_user, $1, 'set') as can_set_role,
              current_setting('search_path') as search_path,
              current_setting('session_replication_role') as replication_role`,
      [role.group],
    );
    const row = result.rows[0];
    if (
      result.rowCount !== 1 ||
      !row ||
      row.session_user !== role.login ||
      row.current_user !== role.login ||
      row.member !== true ||
      row.inherited !== true ||
      row.can_set_role !== false ||
      row.search_path !== "public, pg_catalog" ||
      row.replication_role !== "origin"
    ) {
      throw new Error(`database role ${role.login} did not verify its runtime identity`);
    }
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const ownerUrl = databaseUrl();
  const passwords = new Map(
    RUNTIME_ROLES.map((role) => [role.login, secret(role.passwordEnvironment)] as const),
  );
  if (new Set(passwords.values()).size !== RUNTIME_ROLES.length) {
    throw new Error("runtime database credentials must be distinct");
  }

  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [ROLE_LOCK_KEY]);
    const authority = await client.query<{
      current_user: string;
      rolsuper: boolean;
      rolcreaterole: boolean;
    }>(
      `select current_user, role.rolsuper, role.rolcreaterole
         from pg_catalog.pg_roles role
        where role.rolname = current_user`,
    );
    const owner = authority.rows[0];
    if (
      authority.rowCount !== 1 ||
      !owner ||
      RUNTIME_ROLES.some((role) => role.login === owner.current_user) ||
      (!owner.rolsuper && !owner.rolcreaterole)
    ) {
      throw new Error("runtime role configuration requires the migration owner");
    }
    for (const role of RUNTIME_ROLES) {
      await configureRuntimeRole(client, role, passwords.get(role.login)!);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }

  for (const role of RUNTIME_ROLES) {
    await verifyRuntimeLogin(ownerUrl, role, passwords.get(role.login)!);
  }
  process.stdout.write("Database runtime roles configured and independently verified.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
