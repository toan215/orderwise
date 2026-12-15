import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { JwtAuthGuard } from '../common/jwt-auth.guard';
import { ACCESS_COOKIE, REFRESH_COOKIE, clearAuthCookies, setAuthCookies } from './auth.cookies';

/**
 * Tokens travel only as HttpOnly cookies; response bodies never contain them,
 * so page scripts (and any injected XSS) cannot read or exfiltrate a session.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('register')
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const { user, ...tokens } = await this.auth.register(dto.email, dto.password, dto.fullName, dto.phone);
    setAuthCookies(res, this.config, tokens);
    return { user };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() req: Request) {
    const user = req.user as { id: string };
    return this.auth.me(user.id);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { user, ...tokens } = await this.auth.login(dto.email, dto.password);
    setAuthCookies(res, this.config, tokens);
    return { user };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const tokens = await this.auth.refresh(req.cookies?.[REFRESH_COOKIE]);
      setAuthCookies(res, this.config, tokens);
      return { ok: true };
    } catch (e) {
      clearAuthCookies(res, this.config);
      throw e;
    }
  }

  /** Works with an expired access token: it only needs to know which jti to revoke. */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[ACCESS_COOKIE], req.cookies?.[REFRESH_COOKIE]);
    clearAuthCookies(res, this.config);
    return { ok: true };
  }
}
