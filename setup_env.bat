@echo off
setlocal

rem Change this if you want a different env name
set ENV_NAME=danmuji

where conda >nul 2>nul
if errorlevel 1 (
    echo [ERROR] conda was not found in PATH. Please open an Anaconda/Miniconda prompt.
    exit /b 1
)

echo [INFO] Creating or updating conda env "%ENV_NAME%" with Python 3.11 ...
call conda create -n %ENV_NAME% python=3.11 -y
if errorlevel 1 (
    echo [ERROR] conda create failed.
    exit /b 1
)

echo [INFO] Activating env...
call conda activate %ENV_NAME%
if errorlevel 1 (
    echo [ERROR] conda activate failed. Ensure conda is initialized in your shell.
    exit /b 1
)

echo [INFO] Installing Python dependencies from requirements.txt ...
pip install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] pip install failed.
    exit /b 1
)

echo [DONE] Environment "%ENV_NAME%" is ready. To run server:
echo   call conda activate %ENV_NAME%
echo   python server.py
pause
endlocal
