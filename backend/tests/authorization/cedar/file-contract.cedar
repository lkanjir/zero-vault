// This contract describes the intended decisions for the file authorization pilot.
@id("file_authorization_contract")
permit(principal is User, action, resource is File)
when {
  principal.active && resource.owner.active && !resource.deleted &&
  (if principal == resource.owner then
    action in [
      Action::"entry:read", Action::"entry:rename", Action::"entry:move", Action::"entry:delete",
      Action::"file:download", Action::"file:replace", Action::"share:read", Action::"share:manage"
    ]
  else if context has grant then
    context.grant.recipient == principal && context.grant.file == resource &&
    (if action in [Action::"entry:read", Action::"file:download"] then
      ["viewer", "editor"].contains(context.grant.permission)
    else
      action in [Action::"entry:rename", Action::"file:replace"] && context.grant.permission == "editor") &&
    (if context.grant has expiresAtMs then context.grant.expiresAtMs > context.nowMs else true)
  else false)
};
