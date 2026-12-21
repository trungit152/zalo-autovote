@echo off
chcp 65001 >nul
rem Kiểm tra máy đủ để chạy tool chưa (Node.js + thư viện). Thiếu thì tự cài bằng setup\install.ps1.
rem chay.bat / chay-demo.bat gọi file này bằng "call" để giữ PATH đã chỉnh (thêm thư mục nodejs của tool).
rem Thoát 0 = sẵn sàng, lệnh "node" dùng được. Thoát 1 = lỗi (đã báo và chờ bấm phím).

for %%I in ("%~dp0..") do set "ZAV_NODE=%%~fI\nodejs"
if exist "%ZAV_NODE%\node.exe" set "PATH=%ZAV_NODE%;%PATH%"
node "%~dp0check.cjs" >nul 2>&1 && exit /b 0

"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 goto fail
if exist "%ZAV_NODE%\node.exe" set "PATH=%ZAV_NODE%;%PATH%"
node "%~dp0check.cjs" && exit /b 0

:fail
echo.
echo Chưa chạy được tool. Xem dòng báo lỗi ở trên.
pause
exit /b 1
