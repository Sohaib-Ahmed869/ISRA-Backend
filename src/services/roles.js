const Role = require('../models/Role');
const {
  PERMISSIONS,
  BUILT_IN_ROLES,
  LEGACY_ROLES,
  SUPER_ADMIN_ROLE,
} = require('../config/constants');

const builtIn = new Map(BUILT_IN_ROLES.map((role) => [role.key, role]));

// The role key a stored user role stands for today ('editor' became 'content-manager').
function currentKey(key) {
  return LEGACY_ROLES[key] || key;
}

const isSuperAdmin = (key) => currentKey(key) === SUPER_ADMIN_ROLE;

// The built-in role in the shape the API returns.
function builtInRole(role) {
  return {
    key: role.key,
    name: role.name,
    description: role.description,
    permissions: role.permissions === 'all' ? [...PERMISSIONS] : [...role.permissions],
    builtIn: true,
  };
}

// { key, name, description, permissions, builtIn } for a role key, or null when it is unknown.
// Read from the database on every request, so a changed role applies straight away.
async function findRole(key) {
  const wanted = currentKey(key);
  if (builtIn.has(wanted)) return builtInRole(builtIn.get(wanted));
  const role = await Role.findOne({ key: wanted }).lean();
  if (!role) return null;
  return {
    id: String(role._id),
    key: role.key,
    name: role.name,
    description: role.description,
    permissions: role.permissions.filter((name) => PERMISSIONS.includes(name)),
    builtIn: false,
  };
}

// Every role: the built-in ones first, then the custom ones by name.
async function listRoles() {
  const custom = await Role.find().sort({ name: 1 }).lean();
  return [
    ...BUILT_IN_ROLES.map(builtInRole),
    ...custom.map((role) => ({
      id: String(role._id),
      key: role.key,
      name: role.name,
      description: role.description,
      permissions: role.permissions.filter((name) => PERMISSIONS.includes(name)),
      builtIn: false,
    })),
  ];
}

module.exports = { currentKey, isSuperAdmin, findRole, listRoles, builtIn };
