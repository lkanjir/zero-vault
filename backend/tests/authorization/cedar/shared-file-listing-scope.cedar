// This scope models a row eligible for capability reuse in /shared-with-me.
@id("eligible_shared_file_row")
permit(principal is User, action, resource is File)
when {
  principal.active && resource.owner.active && !resource.deleted && principal != resource.owner &&
  (if context has grant then
    context.grant.recipient == principal && context.grant.file == resource &&
    (if context.grant has expiresAtMs then context.nowMs < context.grant.expiresAtMs else true)
  else false)
};
