import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { CreatePoDto } from './dto/create-po.dto.js';
import { UpdatePoDto } from './dto/update-po.dto.js';
import { ApprovePoDto } from './dto/approve-po.dto.js';
import type { PoStatus } from './po.interface.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { USER_ROLE } from '../users/user.interface.js';
import { parsePaging } from '../common/pagination.util.js';

@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly purchaseOrders: PurchaseOrdersService) {}

  @Get()
  findAll(
    @Query('status', new ParseIntPipe({ optional: true })) status?: number,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('search') search?: string,
  ) {
    const paging = parsePaging(page, pageSize);
    return paging
      ? this.purchaseOrders.findAll(status as PoStatus | undefined, paging, search)
      : this.purchaseOrders.findAll(status as PoStatus | undefined);
  }

  /** Ordered but not yet received. Leave out `page` to get every row (for the export). Before ':id' on purpose. */
  @Get('pending-items')
  pendingItems(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('supplierId') supplierId?: string,
    @Query('location') location?: string,
    @Query('overdueOnly') overdueOnly?: string,
    @Query('search') search?: string,
  ) {
    return this.purchaseOrders.pendingItems(
      { supplierId: Number(supplierId) || undefined, location: location || undefined, overdueOnly: overdueOnly === 'true', search },
      parsePaging(page, pageSize) ?? undefined,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.findOne(id);
  }

  @Post()
  create(@Body() dto: CreatePoDto) {
    return this.purchaseOrders.create(dto);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePoDto) {
    return this.purchaseOrders.update(id, dto);
  }

  @Post(':id/send-for-approval')
  sendForApproval(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.sendForApproval(id);
  }

  @Roles(USER_ROLE.Admin)
  @Post(':id/approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body() dto: ApprovePoDto) {
    return this.purchaseOrders.approve(id, dto.acknowledgeThreshold ?? false);
  }

  @Post(':id/send-to-supplier')
  sendToSupplier(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.sendToSupplier(id);
  }

  @Post(':id/close')
  close(@Param('id', ParseIntPipe) id: number) {
    return this.purchaseOrders.close(id);
  }
}
