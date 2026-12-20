# Offline copy of the tracker. The live connection and launch controls are removed.
$Once=$true
function Format-PearlTime($time){
  if(!$time){return '--'}
  [DateTimeOffset]::FromUnixTimeSeconds([long][math]::Floor($time)).ToLocalTime().ToString('HH:mm:ss')
}
function Format-PearlUSD($value){
  ([double]$value).ToString('$0.0000;-$0.0000;$0.0000',[Globalization.CultureInfo]::InvariantCulture)
}
function Write-PearlView($s){
  if($s.publicView -or !$s.mode){throw 'Authentication required'}
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $state=$s.mode.ToUpperInvariant()
  if($state -eq 'LIVE'){
    $state=if($now-$s.checked -gt 45){'STALE'}elseif($s.jobs|Where-Object {$_.online -and !$_.paused -and $_.state -eq 'running'}){'MINING'}elseif($s.jobs.Count){'RENTED'}else{'SCANNING'}
  }
  if(!$Once){Clear-Host}
  Write-Host " PEARL / CLOUD MINING CONSOLE     $state     |     $(Format-PearlTime $now)" -ForegroundColor Cyan
  Write-Host " Last scan $(Format-PearlTime $s.lastScan)    $($s.scans) scans   $($s.bids) bids   $($s.qualified) qualified   ROI 10/7.5/5%"
  Write-Host " Interruptible $($s.markets.bid)    On-demand $($s.markets.'on-demand')    Vast $(Format-PearlTime $s.checked)    Pool $(Format-PearlTime $s.poolAt)"
  if($s.error){Write-Host " $($s.error)" -ForegroundColor Yellow}
  Write-Host (" KRYPTEX   {0:F2} TH/s (30m)   {1} valid   {2} rejected   PEARL/USD {3}" -f $s.th,$s.valid,$s.invalid,(Format-PearlUSD $s.price)) -ForegroundColor Cyan
  Write-Host (" Pending {0:F8}    Confirmed {1:F8}    Paid {2:F8}" -f $s.pending,$s.confirmed,$s.paid)
  $net=$s.total*$s.price-$s.lifetimeSpend
  Write-Host " Credit $(Format-PearlUSD $s.credit)   Used $(Format-PearlUSD $s.lifetimeSpend)   Net incl. pending $(Format-PearlUSD $net)   Reserve USD 0.55"
  if($s.jobs.Count){
    Write-Host ' INSTANCE   GPU               STATUS       SHARES   USD/H     SPENT     VALUE     P&L EST.' -ForegroundColor Cyan
    foreach($j in $s.jobs){
      $status=if($j.paused){'Queued'}elseif($j.online -and $j.state -eq 'running'){'Mining'}else{$j.state}
      $value=$j.coins*$s.price
      Write-Host (' {0,-10} {1,-17} {2,-12} {3,-8} {4,-9} {5,-9} {6,-9} {7}' -f $j.id,"$($j.n)x $($j.gpu)",$status,$j.valid,(Format-PearlUSD $j.cost),(Format-PearlUSD $j.charge),(Format-PearlUSD $value),(Format-PearlUSD ($value-$j.charge)))
    }
  }
  Write-Host ' BID HISTORY / PROJECTED RETURNS' -ForegroundColor Cyan
  foreach($b in ($s.bidLog|Select-Object -First 4)){
    Write-Host (' {0}  {1,-18} {2}/h    {3,7:P1}    {4}' -f (Format-PearlTime $b.t),($b.gpu -replace '\uFFFD','x'),(Format-PearlUSD $b.cost),$b.roi,$b.result)
  }
  Write-Host ' LIVE EVENTS' -ForegroundColor Cyan
  foreach($e in ($s.events|Select-Object -First 7)){Write-Host " $(Format-PearlTime $e.t)  $($e.text)"}
}
$now=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
Write-Host ' OFFLINE DEMO / SYNTHETIC DATA' -ForegroundColor Yellow
Write-PearlView ([pscustomobject]@{
 mode='live';checked=$now-2;poolAt=$now-5;lastScan=$now-3
 scans=120;bids=3;qualified=1;markets=@{bid=192;'on-demand'=192}
 price=1.5;credit=2.9;lifetimeSpend=0.10;total=0.07
 pending=0.02;confirmed=0.05;paid=0;th=100;valid=70;invalid=0
 jobs=@(@{id=101;n=1;gpu='RTX 4090';state='running';online=$true;valid=40;cost=0.12;charge=0.05;coins=0.04})
 bidLog=@(@{t=$now-1500;gpu='RTX 4090';cost=0.12;roi=0.1;result='Mining'})
 events=@(@{t=$now-3;text='Scan complete'},@{t=$now-45;text='Pool rewards updated'})
})
