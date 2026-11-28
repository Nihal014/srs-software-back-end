import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { GrnService } from './grn.service.js';
import { CreateGrnDto } from './dto/create-grn.dto.js';
import { parsePaging } from '../common/pagination.util.js';
import { UpdateGrnDto } from './dto/update-grn.dto.js';
import { SendBackGrnDto } from './dto/send-back-grn.dto.js';
import type { GrnStatus } from './grn.interface.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../auth/auth.service.js';
import { USER_ROLE } from '../users/user.interface.js';

@Controller('grns')
export class GrnController {
  constructor(private readonly grn: GrnService) {}

  @Get()
  findAll(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('search') search?: string,
    @Query('status', new ParseIntPipe({ optional: true })) status?: number,
  ) {
    const paging = parsePaging(page, pageSize);
    return paging ? this.grn.findAll(paging, search, status as GrnStatus | undefined) : this.grn.findAll();
  }

  @Get('new-context')
  newContext(@Query('poId', ParseIntPipe) poId: number) {
    return this.grn.newContext(poId);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.grn.findOne(id);
  }

  @Get(':id/draft-context')
  draftContext(@Param('id', ParseIntPipe) id: number) {
    return this.grn.draftContext(id);
  }

  @Post()
  create(@Body() dto: CreateGrnDto, @CurrentUser() user: JwtPayload) {
    return this.grn.create(dto, user.sub);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateGrnDto) {
    return this.grn.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.grn.remove(id);
  }

  @Post(':id/send-for-approval')
  sendForApproval(@Param('id', ParseIntPipe) id: number) {
    return this.grn.sendForApproval(id);
  }

  // Approval is what puts the goods into stock, so it is Admin-only, as on the purchase order.
  @Roles(USER_ROLE.Admin)
  @Post(':id/approve')
  approve(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: JwtPayload) {
    return this.grn.approve(id, user.sub);
  }

  @Roles(USER_ROLE.Admin)
  @Post(':id/send-back')
  sendBack(@Param('id', ParseIntPipe) id: number, @Body() dto: SendBackGrnDto) {
    return this.grn.sendBack(id, dto.reason);
  }
}
