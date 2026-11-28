@id("deny_inactive_users_or_deleted_file")
forbid(principal is User, action, resource is File)
when {
  !principal.active || !resource.owner.active || resource.deleted
};

@id("allow_file_owner")
permit(
  principal is User,
  action in [
    Action::"entry:read", Action::"entry:rename", Action::"entry:move", Action::"entry:delete",
    Action::"file:download", Action::"file:replace", Action::"share:read", Action::"share:manage"
  ],
  resource is File
)
when {
  principal == resource.owner
};

@id("allow_file_grantee")
permit(
  principal is User,
  action in [Action::"entry:read", Action::"file:download", Action::"entry:rename", Action::"file:replace"],
  resource is File
)
when {
  context has grant &&
  context.grant.recipient == principal &&
  context.grant.file == resource &&
  (
    context.grant.permission == "editor" ||
    (context.grant.permission == "viewer" && action in [Action::"entry:read", Action::"file:download"])
  ) &&
  (if context.grant has expiresAtMs then context.nowMs < context.grant.expiresAtMs else true)
};
