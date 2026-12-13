param(
  [Parameter(Mandatory = $true)]
  [string]$AttachmentPath,
  [Parameter(Mandatory = $true)]
  [ValidateRange(1, 1000000000)]
  [long]$Amount,
  [Parameter(Mandatory = $true)]
  [ValidateSet('BRI', 'BCA', 'HIBANK')]
  [string]$Bank,
  [Parameter(Mandatory = $true)]
  [string]$FileName
)

$ErrorActionPreference = 'Stop'

try {
  if (-not (Test-Path -LiteralPath $AttachmentPath -PathType Leaf)) {
    throw 'File bukti transfer tidak ditemukan.'
  }

  $bankAccounts = @{
    BRI = '213501015773506'
    BCA = '6320677767'
    HIBANK = '610109081'
  }
  $amountText = $Amount.ToString('N0', [System.Globalization.CultureInfo]::GetCultureInfo('id-ID'))
  $outlook = New-Object -ComObject Outlook.Application
  $mail = $outlook.CreateItem(0)
  $mail.To = 'ssarifin@gmail.com'
  $mail.Subject = "Konfirmasi Donasi WS POS - Rp$amountText"
  $mail.Body = @"
Halo Syamsul Arifin,

Saya ingin mengonfirmasi donasi untuk WS POS.
Nominal donasi: Rp$amountText
Bank tujuan: $Bank ($($bankAccounts[$Bank]))
Atas nama: Syamsul Arifin

Bukti transfer terlampir.
Terima kasih.
"@
  $mail.Attachments.Add($AttachmentPath, 1, 1, $FileName) | Out-Null
  $mail.Display()
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
