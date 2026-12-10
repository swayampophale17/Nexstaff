@echo off
rem Allows NexStaff (port 8888) through Windows Firewall. Re-running is safe.
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Asking for administrator permission...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
netsh advfirewall firewall delete rule name="NexStaff 8888" >nul 2>&1
netsh advfirewall firewall add rule name="NexStaff 8888" dir=in action=allow protocol=TCP localport=8888
if %errorlevel% equ 0 (echo Done. Port 8888 is now allowed.) else (echo Something went wrong.)
pause
