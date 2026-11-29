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
  principal == resource.owner && principal.active && !resource.deleted
};

@id("allow_shared_viewer")
permit(
  principal is User,
  action in [Action::"entry:read", Action::"file:download"],
  resource is File
)
when {
  principal.active && resource.owner.active && !resource.deleted &&
  context has grant &&
  context.grant.recipient == principal &&
  context.grant.file == resource &&
  context.grant.permission == "viewer" &&
  (if context.grant has expiresAtMs then context.nowMs < context.grant.expiresAtMs else true)
};

@id("allow_shared_editor")
permit(
  principal is User,
  action in [Action::"entry:read", Action::"file:download", Action::"entry:rename", Action::"file:replace"],
  resource is File
)
when {
  principal.active && resource.owner.active && !resource.deleted &&
  context has grant &&
  context.grant.recipient == principal &&
  context.grant.file == resource &&
  context.grant.permission == "editor" &&
  (if context.grant has expiresAtMs then context.nowMs < context.grant.expiresAtMs else true)
};
