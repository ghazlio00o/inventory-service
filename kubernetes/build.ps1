#Requires -Version 7.4
param(
  [string]$GatewayDir = (Join-Path $PSScriptRoot '../../API-Gateway-and-Service-Discovery/api-gateway'),
  [string]$Kind = 'kind',
  [ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Cluster = 'inventory-local'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path $PSScriptRoot
if ((git -C $GatewayDir rev-parse HEAD) -ne '34c800dc9d7969ca78d78d7794c3c864c0cf5688' -or (git -C $GatewayDir status --porcelain)) { throw 'Expected a clean collective Gateway at 34c800d' }
$node = "$Cluster-control-plane"
if ((@(& $Kind get nodes --name $Cluster) -join ',') -ne $node) { throw 'Wrong local kind cluster' }
$images = @()
foreach ($stage in 'writer','python','bootstrap') {
    $tag = "inventory-local/$stage`:1"
    docker build -q --target $stage -t $tag $root
    $images += $tag
}
docker build -q -t inventory-local/gateway:34c800d $GatewayDir
$images += 'inventory-local/gateway:34c800d'
$infra = @{
    'inventory-local/postgres:17.12' = 'postgres:17.12@sha256:2c8b5bd9fc09bfde001dd6a6f7cd19294a20be098d555b64c945a1de8a233a49'
    'inventory-local/kafka:4.4.0' = 'apache/kafka:4.4.0@sha256:833b867a9585a141da455dc2b57431c65cbccb27f11c91f694444cca9f777e0f'
}
foreach ($tag in $infra.Keys) {
    $ref = $infra[$tag]
    if (!(docker image ls -q $ref)) { docker pull $ref }
    docker tag $ref $tag
    $images += $tag
}
# PowerShell 7.4+ preserves binary streams between native commands.
docker image save --platform linux/amd64 @images | docker exec -i $node ctr -n k8s.io images import --platform linux/amd64 -
