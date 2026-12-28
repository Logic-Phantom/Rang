# 랭 위젯(안드로이드) 빌드. JDK·SDK 경로는 이 창에만 지정한다(전역 환경 변수를 바꾸지 않음)
#   npm run android            설치용 APK → android/app/build/outputs/apk/release/app-release.apk
#   npm run android:test       단위 시험
#   npm run android:install    USB 로 연결한 폰에 설치
param([string]$Task = 'assembleRelease')
$ErrorActionPreference = 'Stop'
$env:JAVA_HOME = if ($env:RANG_JAVA_HOME) { $env:RANG_JAVA_HOME } else { 'C:\Android\jdk-17' }
$env:ANDROID_HOME = if ($env:RANG_ANDROID_HOME) { $env:RANG_ANDROID_HOME } else { 'C:\Android\Sdk' }
Push-Location (Join-Path (Split-Path -Parent $PSScriptRoot) 'android')
try {
  & .\gradlew.bat ($Task -split '\s+') --console=plain
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
